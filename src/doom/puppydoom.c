/* Doom on PuppyRouter: the engine runs here, the browser is screen, speaker and keyboard.
 * SPDX-License-Identifier: GPL-2.0-only (it is linked with doomgeneric)
 *
 * stdin/stdout is a socket that puppyd relays to the desktop. Messages to the browser:
 *   type(1) length(3, big endian) data
 *   F  changed pixels: repeated skip(2) count(2) data(4*count), in units of 4 pixels
 *   P  palette, 768 bytes          L  sound data: id(1), DMX sound lump
 *   S  start sound: channel, id, volume(0-127), separation(0-255)
 *   V  change sound: channel, volume, separation       X  stop sound: channel
 * and from the browser, always two bytes:
 *   0 key  released    1 key  pressed    2 -  a frame was shown    3 dx  mouse moved
 */
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#include "d_event.h"
#include "doomgeneric.h"
#include "doomtype.h"
#include "i_sound.h"
#include "i_video.h"
#include "m_misc.h"
#include "w_file.h"
#include "w_wad.h"
#include "z_zone.h"

#define W 320
#define H 200
#define AHEAD 2			/* frames on their way to the browser at once */

static int sock = -1, inflight;

/* -------------------------------------------------------------- stream */

static void put(const void *d, size_t n)
{
	const char *p = d;
	while (n) {
		ssize_t w = write(sock, p, n);
		if (w < 0 && errno == EINTR)
			continue;
		if (w <= 0)
			_exit(0);	/* the window was closed */
		p += w;
		n -= w;
	}
}

static void msg(char type, const void *d, size_t n)
{
	unsigned char h[4] = { type, n >> 16, n >> 8, n };
	put(h, 4);
	put(d, n);
}

/* --------------------------------------------------------------- input */

static unsigned char in[256];
static size_t inlen;
static struct { unsigned char down, key; } keys[64];
static unsigned khead, ktail;

static void input(void)
{
	struct pollfd p = { sock, POLLIN, 0 };
	int dx = 0;
	while (poll(&p, 1, 0) > 0) {
		ssize_t n = read(sock, in + inlen, sizeof in - inlen);
		if (n <= 0)
			_exit(0);
		inlen += n;
		size_t i = 0;
		for (; i + 1 < inlen; i += 2) {
			if (in[i] < 2 && khead - ktail < 64) {
				keys[khead % 64].down = in[i];
				keys[khead++ % 64].key = in[i + 1];
			} else if (in[i] == 2 && inflight) {
				inflight--;
			} else if (in[i] == 3) {
				dx += (signed char)in[i + 1];
			}
		}
		memmove(in, in + i, inlen - i);
		inlen -= i;
	}
	if (dx) {
		event_t e = { ev_mouse, 0, dx * 4, 0 };
		D_PostEvent(&e);
	}
}

int DG_GetKey(int *pressed, unsigned char *key)
{
	if (ktail == khead)
		input();
	if (ktail == khead)
		return 0;
	*pressed = keys[ktail % 64].down;
	*key = keys[ktail++ % 64].key;
	return 1;
}

/* -------------------------------------------------------------- screen */

void DG_DrawFrame(void)
{
	static uint32_t old[W * H / 4];
	static unsigned char out[W * H + W * H / 2];
	static int first = 1;
	const uint32_t *new = (const uint32_t *)DG_ScreenBuffer;
	size_t o = 0;
	input();
	if (inflight >= AHEAD)
		return;		/* slow browser or network: skip this one */
	if (palette_changed) {
		unsigned char p[768];
		for (int i = 0; i < 256; i++) {
			p[i * 3] = colors[i].r;
			p[i * 3 + 1] = colors[i].g;
			p[i * 3 + 2] = colors[i].b;
		}
		msg('P', p, sizeof p);
		palette_changed = false;
	}
	for (int i = 0, last = 0; i < W * H / 4;) {
		if (!first && new[i] == old[i]) {
			i++;
			continue;
		}
		int s = i, e = i + 1;	/* a run may contain single unchanged words */
		while (e < W * H / 4 && (first || new[e] != old[e] || (e + 1 < W * H / 4 && new[e + 1] != old[e + 1])))
			e++;
		out[o++] = (s - last) >> 8;
		out[o++] = s - last;
		out[o++] = (e - s) >> 8;
		out[o++] = e - s;
		memcpy(out + o, new + s, (e - s) * 4);
		memcpy(old + s, new + s, (e - s) * 4);
		o += (e - s) * 4;
		last = i = e;
	}
	first = 0;
	if (o) {
		msg('F', out, o);
		inflight++;
	}
}

/* --------------------------------------------------------------- sound */

static boolean prefix, sent[256];
static uint32_t until[256];
static snddevice_t devs[] = { SNDDEVICE_SB };
int use_libsamplerate;
float libsamplerate_scale = 1;

static boolean snd_init(boolean p) { prefix = p; return true; }
static void nothing(void) { }
static void cache(sfxinfo_t *s, int n) { (void)s; (void)n; }

static int lump(sfxinfo_t *s)
{
	char n[16];
	if (s->link)
		s = s->link;
	M_snprintf(n, sizeof n, "%s%s", prefix ? "ds" : "", s->name);
	return W_CheckNumForName(n);
}

static int start(sfxinfo_t *s, int ch, int vol, int sep)
{
	extern sfxinfo_t S_sfx[];
	int id = (s->link ? s->link : s) - S_sfx, l = s->lumpnum;
	if (id < 0 || id > 255 || ch < 0 || ch > 255 || l < 0)
		return -1;
	int n = W_LumpLength(l);
	unsigned char *d = W_CacheLumpNum(l, PU_STATIC);
	int rate = n > 8 ? d[2] | d[3] << 8 : 0;
	if (rate && !sent[id]) {
		unsigned char h[5] = { 'L', (n + 1) >> 16, (n + 1) >> 8, n + 1, id };
		put(h, 5);
		put(d, n);
		sent[id] = true;
	}
	W_ReleaseLumpNum(l);
	if (!rate)
		return -1;
	msg('S', (unsigned char[]){ ch, id, vol, sep }, 4);
	until[ch] = DG_GetTicksMs() + n * 1000u / rate;
	return ch;
}

static void stop(int ch)
{
	if (ch >= 0 && ch < 256 && until[ch]) {
		msg('X', (unsigned char[]){ ch }, 1);
		until[ch] = 0;
	}
}

static void params(int ch, int vol, int sep)
{
	static unsigned char was[256][2];
	if (ch < 0 || ch > 255 || (was[ch][0] == vol && was[ch][1] == sep))
		return;
	was[ch][0] = vol;
	was[ch][1] = sep;
	msg('V', (unsigned char[]){ ch, vol, sep }, 3);
}

static boolean playing(int ch)
{
	return ch >= 0 && ch < 256 && until[ch] && (int32_t)(until[ch] - DG_GetTicksMs()) > 0;
}

sound_module_t DG_sound_module = { devs, 1, snd_init, nothing, lump, nothing, params, start, stop, playing, cache };

/* no music: a synthesizer does not fit in here */
static boolean no(void) { return false; }
static void vol1(int v) { (void)v; }
static void *reg(void *d, int n) { (void)d; (void)n; return NULL; }
static void unreg(void *h) { (void)h; }
static void play(void *h, boolean l) { (void)h; (void)l; }
music_module_t DG_music_module = { devs, 1, no, nothing, vol1, nothing, nothing, reg, unreg, play, nothing, no, nothing };

/* ------------------------------------------------- data file, in place */

extern wad_file_class_t stdc_wad_file;	/* takes the place of w_file_stdc.c */

static wad_file_t *w_open(char *path)
{
	struct stat s;
	int fd = open(path, O_RDONLY | O_CLOEXEC);
	if (fd < 0)
		return NULL;
	if (fstat(fd, &s) || s.st_size < 12) {
		close(fd);
		return NULL;
	}
	void *m = mmap(NULL, s.st_size, PROT_READ | PROT_WRITE, MAP_PRIVATE, fd, 0);
	close(fd);
	if (m == MAP_FAILED)
		return NULL;
	if (!strncmp(path, "/tmp/", 5))
		unlink(path);	/* its memory is given back as soon as we exit */
	wad_file_t *f = Z_Malloc(sizeof *f, PU_STATIC, 0);
	f->file_class = &stdc_wad_file;
	f->mapped = m;
	f->length = s.st_size;
	return f;
}

static void w_close(wad_file_t *f)
{
	munmap(f->mapped, f->length);
	Z_Free(f);
}

static size_t w_read(wad_file_t *f, unsigned int o, void *b, size_t n)
{
	if (o >= f->length)
		return 0;
	if (n > f->length - o)
		n = f->length - o;
	memcpy(b, f->mapped + o, n);
	return n;
}

wad_file_class_t stdc_wad_file = { w_open, w_close, w_read };

/* ---------------------------------------------------------------- rest */

void DG_Init(void) { }
void DG_SetWindowTitle(const char *t) { (void)t; }

void DG_SleepMs(uint32_t ms)
{
	struct timespec t = { ms / 1000, ms % 1000 * 1000000L };
	nanosleep(&t, NULL);
}

uint32_t DG_GetTicksMs(void)
{
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec * 1000u + t.tv_nsec / 1000000;
}

static long available(void)
{
	char t[512] = "", *p;
	int fd = open("/proc/meminfo", O_RDONLY);
	if (fd < 0 || read(fd, t, sizeof t - 1) <= 0 || !(p = strstr(t, "MemAvailable:")))
		return 1 << 20;
	close(fd);
	return strtol(p + 13, NULL, 10);
}

int main(int argc, char **argv)
{
	struct stat s;
	if (fstat(0, &s) || !S_ISSOCK(s.st_mode)) {
		puts("Doom needs a screen: start it from the desktop menu.");
		return 1;
	}
	sock = fcntl(0, F_DUPFD_CLOEXEC, 3);
	dup2(open("/dev/null", O_RDONLY), 0);
	int log = open("/tmp/log/doom", O_WRONLY | O_CREAT | O_TRUNC, 0644);
	dup2(log < 0 ? 0 : log, 1);
	dup2(1, 2);
	setvbuf(stdout, NULL, _IOLBF, 0);

	/* being a router comes first */
	setpriority(PRIO_PROCESS, 0, 5);
	int o = open("/proc/self/oom_score_adj", O_WRONLY);
	if (o >= 0) {
		if (write(o, "1000", 4) < 0)
			perror("oom_score_adj");
		close(o);
	}
	if (available() < 4000) {
		unlink("/tmp/doom1.wad");
		puts("Error: there is not enough free memory. Close other programs and try again.");
		return 1;
	}
	mkdir("/root/.doom", 0755);
	if (chdir("/root/.doom"))
		perror("/root/.doom");
	char *def[] = { "doom", "-iwad", "/tmp/doom1.wad", "-savedir", "/root/.doom/", NULL };
	if (argc > 1)
		doomgeneric_Create(argc, argv);
	else
		doomgeneric_Create(5, def);
	for (;;)
		doomgeneric_Tick();
}
