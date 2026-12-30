/*
 * puppyd - the PuppyRouter desktop server
 *
 * One small poll() loop that serves the web desktop, runs terminals over
 * WebSockets, exposes a little file/process/LED API and forwards DNS.
 *
 * SPDX-License-Identifier: MIT
 */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <crypt.h>
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <ftw.h>
#include <limits.h>
#include <net/if.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pty.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/random.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/sysinfo.h>
#include <sys/types.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

#define MAXCONN   24
#define MAXTERM   6
#define INCAP     8192		/* request header or one WebSocket frame */
#define OUTHIGH   (32 * 1024)	/* stop reading a source above this */
#define MAXSESS   8
#define MAXDNS    24
#define SESSLIFE  (7 * 24 * 3600)

/* ------------------------------------------------------------ buffers */

struct buf { char *p; size_t len, cap; int bad; };

static void badd(struct buf *b, const void *d, size_t n)
{
	if (b->bad)
		return;
	if (b->len + n + 1 > b->cap) {
		size_t c = b->cap ? b->cap : 512;
		while (c < b->len + n + 1)
			c *= 2;
		char *q = realloc(b->p, c);
		if (!q) {
			b->bad = 1;
			return;
		}
		b->p = q;
		b->cap = c;
	}
	memcpy(b->p + b->len, d, n);
	b->len += n;
	b->p[b->len] = 0;
}

static void bstr(struct buf *b, const char *s) { badd(b, s, strlen(s)); }

__attribute__((format(printf, 2, 3)))
static void bfmt(struct buf *b, const char *f, ...)
{
	char t[512];
	va_list a;
	va_start(a, f);
	int n = vsnprintf(t, sizeof t, f, a);
	va_end(a);
	if (n > 0)
		badd(b, t, (size_t)n < sizeof t ? (size_t)n : sizeof t - 1);
}

static void bjson(struct buf *b, const char *s)
{
	badd(b, "\"", 1);
	for (; *s; s++) {
		unsigned char c = *s;
		if (c == '"' || c == '\\') {
			char t[2] = { '\\', (char)c };
			badd(b, t, 2);
		} else if (c < 32) {
			bfmt(b, "\\u%04x", c);
		} else {
			badd(b, s, 1);
		}
	}
	badd(b, "\"", 1);
}

static void bfree(struct buf *b) { free(b->p); memset(b, 0, sizeof *b); }

/* ------------------------------------------------------------- globals */

struct conn {
	int fd;			/* -1 = free slot */
	struct in_addr peer;
	time_t last;
	char in[INCAP + 1];
	size_t inlen;
	struct buf out;
	size_t outoff;
	int closing;		/* close once out is flushed */
	int src;		/* fd being streamed to the client */
	pid_t srcpid;
	int up;			/* upload destination */
	uint64_t uprem;
	char *uptmp, *updst;
	int ws, pty;
	pid_t pid;
};

static struct conn *conns[MAXCONN];
static struct { char tok[33]; time_t last; } sess[MAXSESS];
static struct { struct in_addr ip; int n; time_t until; } fails[8];
static const char *docroot = "/www", *conffile = "/etc/puppy.conf",
	*shadow = "/etc/shadow", *button, *iface, *puppycmd = "/usr/sbin/puppy";
static int port = 80, dnsport = 53;
static struct in_addr lanip;

static time_t now(void)
{
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec;
}

static void nonblock(int fd)
{
	fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
	fcntl(fd, F_SETFD, FD_CLOEXEC);
}

static int slurp(const char *path, char *b, size_t n)
{
	int fd = open(path, O_RDONLY | O_CLOEXEC);
	if (fd < 0) {
		b[0] = 0;
		return -1;
	}
	size_t got = 0;
	ssize_t r;
	while (got < n - 1 && (r = read(fd, b + got, n - 1 - got)) > 0)
		got += r;
	close(fd);
	b[got] = 0;
	return got;
}

static int spit(const char *path, const char *s)
{
	int fd = open(path, O_WRONLY | O_CLOEXEC);
	if (fd < 0)
		return -1;
	ssize_t r = write(fd, s, strlen(s));
	close(fd);
	return r < 0 ? -1 : 0;
}

/* write a small file safely: temp file, sync, rename */
static int replace_file(const char *path, const char *d, size_t n, mode_t mode)
{
	char tmp[PATH_MAX];
	if (snprintf(tmp, sizeof tmp, "%s.new", path) >= (int)sizeof tmp)
		return -1;
	unlink(tmp);
	int fd = open(tmp, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, mode);
	if (fd < 0)
		return -1;
	int ok = write(fd, d, n) == (ssize_t)n && fsync(fd) == 0;
	if (close(fd) || !ok || rename(tmp, path)) {
		unlink(tmp);
		return -1;
	}
	return 0;
}

/* ------------------------------------------------------ sha1 / base64 */

static void sha1(const uint8_t *d, size_t n, uint8_t out[20])
{
	uint32_t h[5] = { 0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0 };
	uint8_t blk[64];
	size_t total = ((n + 8) / 64 + 1) * 64;
	for (size_t off = 0; off < total; off += 64) {
		for (int i = 0; i < 64; i++) {
			size_t k = off + i;
			uint8_t c = 0;
			if (k < n)
				c = d[k];
			else if (k == n)
				c = 0x80;
			else if (k >= total - 8)
				c = (uint64_t)n * 8 >> (8 * (total - 1 - k));
			blk[i] = c;
		}
		uint32_t w[80], a = h[0], b = h[1], c = h[2], e = h[4], dd = h[3];
		for (int i = 0; i < 16; i++)
			w[i] = (uint32_t)blk[i * 4] << 24 | blk[i * 4 + 1] << 16 |
				blk[i * 4 + 2] << 8 | blk[i * 4 + 3];
		for (int i = 16; i < 80; i++) {
			uint32_t x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
			w[i] = x << 1 | x >> 31;
		}
		for (int i = 0; i < 80; i++) {
			uint32_t f, k;
			if (i < 20)
				f = (b & c) | (~b & dd), k = 0x5a827999;
			else if (i < 40)
				f = b ^ c ^ dd, k = 0x6ed9eba1;
			else if (i < 60)
				f = (b & c) | (b & dd) | (c & dd), k = 0x8f1bbcdc;
			else
				f = b ^ c ^ dd, k = 0xca62c1d6;
			uint32_t t = (a << 5 | a >> 27) + f + e + k + w[i];
			e = dd;
			dd = c;
			c = b << 30 | b >> 2;
			b = a;
			a = t;
		}
		h[0] += a; h[1] += b; h[2] += c; h[3] += dd; h[4] += e;
	}
	for (int i = 0; i < 20; i++)
		out[i] = h[i / 4] >> (24 - 8 * (i % 4));
}

static void base64(const uint8_t *d, size_t n, char *o)
{
	static const char t[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	for (size_t i = 0; i < n; i += 3) {
		uint32_t v = d[i] << 16 | (i + 1 < n ? d[i + 1] << 8 : 0) | (i + 2 < n ? d[i + 2] : 0);
		*o++ = t[v >> 18];
		*o++ = t[v >> 12 & 63];
		*o++ = i + 1 < n ? t[v >> 6 & 63] : '=';
		*o++ = i + 2 < n ? t[v & 63] : '=';
	}
	*o = 0;
}

/* ------------------------------------------------- passwords, sessions */

static int same(const char *a, const char *b)
{
	size_t n = strlen(a);
	unsigned char d = n != strlen(b);
	for (size_t i = 0; i < n && b[i]; i++)
		d |= a[i] ^ b[i];
	return !d;
}

/* root's hash; "" when no password was set yet, NULL if unreadable/locked */
static char *root_hash(void)
{
	static char b[4096];
	if (slurp(shadow, b, sizeof b) < 0)
		return NULL;
	char *p = strncmp(b, "root:", 5) ? strstr(b, "\nroot:") : b;
	if (!p)
		return NULL;
	p += *p == '\n' ? 6 : 5;
	char *e = strpbrk(p, ":\n");
	if (!e)
		return NULL;
	*e = 0;
	return *p == '!' || *p == '*' ? NULL : p;
}

static int check_password(const char *pw)
{
	char *h = root_hash();
	if (!h || !*h)
		return 0;
	char *c = crypt(pw, h);
	return c && same(c, h);
}

static int set_password(const char *pw)
{
	static const char a[] = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789./";
	uint8_t r[16];
	char salt[24] = "$5$", old[4096];
	if (getrandom(r, sizeof r, 0) != sizeof r)
		return -1;
	for (int i = 0; i < 16; i++)
		salt[3 + i] = a[r[i] & 63];
	char *h = crypt(pw, salt);
	if (!h || strncmp(h, "$5$", 3) || slurp(shadow, old, sizeof old) < 0)
		return -1;
	char *p = strncmp(old, "root:", 5) ? strstr(old, "\nroot:") : old;
	if (!p)
		return -1;
	p += *p == '\n' ? 6 : 5;
	char *e = strchr(p, ':');
	if (!e)
		return -1;
	struct buf b = { 0 };
	badd(&b, old, p - old);
	bstr(&b, h);
	bstr(&b, e);
	int rc = b.bad ? -1 : replace_file(shadow, b.p, b.len, 0600);
	bfree(&b);
	return rc;
}

static const char *new_session(void)
{
	int k = 0;
	for (int i = 0; i < MAXSESS; i++)
		if (sess[i].last < sess[k].last)
			k = i;
	uint8_t r[16];
	if (getrandom(r, sizeof r, 0) != sizeof r)
		return NULL;
	for (int i = 0; i < 16; i++)
		sprintf(sess[k].tok + 2 * i, "%02x", r[i]);
	sess[k].last = now() + 1;
	return sess[k].tok;
}

static int find_session(const char *cookie)
{
	const char *p = cookie;
	while (p && (p = strstr(p, "puppy="))) {
		if (p == cookie || p[-1] == ' ' || p[-1] == ';') {
			char t[33] = "";
			strncpy(t, p + 6, 32);
			if (strlen(t) == 32)
				for (int i = 0; i < MAXSESS; i++)
					if (sess[i].tok[0] && same(t, sess[i].tok) &&
					    now() - sess[i].last < SESSLIFE) {
						sess[i].last = now() + 1;
						return i;
					}
		}
		p += 6;
	}
	return -1;
}

/* ------------------------------------------------------ http responses */

static void head(struct conn *c, int code, const char *type, long long len, const char *extra)
{
	const char *t = code == 200 ? "OK" : code == 400 ? "Bad Request" :
		code == 401 ? "Unauthorized" : code == 403 ? "Forbidden" :
		code == 404 ? "Not Found" : code == 429 ? "Too Many Requests" :
		code == 413 ? "Too Large" : "Error";
	bfmt(&c->out, "HTTP/1.1 %d %s\r\nContent-Type: %s\r\nConnection: close\r\n"
	     "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n"
	     "Referrer-Policy: no-referrer\r\n", code, t, type);
	bstr(&c->out, "Content-Security-Policy: default-src 'self' 'unsafe-inline' data: blob:; frame-ancestors 'none'\r\n");
	if (len >= 0)
		bfmt(&c->out, "Content-Length: %lld\r\n", len);
	if (extra)
		bstr(&c->out, extra);
	bstr(&c->out, "\r\n");
	c->closing = 1;
}

static void reply(struct conn *c, int code, const char *text)
{
	head(c, code, "text/plain; charset=utf-8", strlen(text), NULL);
	bstr(&c->out, text);
}

static void reply_json(struct conn *c, struct buf *b)
{
	if (b->bad) {
		reply(c, 500, "out of memory");
	} else {
		head(c, 200, "application/json", b->len, NULL);
		badd(&c->out, b->p, b->len);
	}
	bfree(b);
}

static void reply_errno(struct conn *c, int e)
{
	reply(c, e == ENOENT ? 404 : 500, strerror(e));
}

/* run a fixed command and stream what it prints */
static void reply_cmd(struct conn *c, const char *a1, const char *a2, const char *type, const char *extra)
{
	int p[2];
	if (pipe2(p, O_CLOEXEC)) {
		reply_errno(c, errno);
		return;
	}
	pid_t pid = fork();
	if (pid == 0) {
		int nul = open("/dev/null", O_RDONLY);
		dup2(nul, 0);
		dup2(p[1], 1);
		if (strcmp(a1, "backup"))
			dup2(p[1], 2);
		setsid();
		execl(puppycmd, "puppy", a1, a2, (char *)NULL);
		_exit(127);
	}
	close(p[1]);
	if (pid < 0) {
		close(p[0]);
		reply(c, 500, "cannot start command");
		return;
	}
	nonblock(p[0]);
	c->src = p[0];
	c->srcpid = pid;
	head(c, 200, type, -1, extra);
}

/* ------------------------------------------------------------ requests */

struct req { char *method, *path, *query, *cookie, *host, *origin, *wskey; int puppy; long long len; };

static void urldecode(char *s)
{
	char *o = s;
	for (; *s; s++) {
		if (*s == '%' && isxdigit((unsigned char)s[1]) && isxdigit((unsigned char)s[2])) {
			char h[3] = { s[1], s[2], 0 };
			*o++ = strtol(h, NULL, 16);
			s += 2;
		} else {
			*o++ = *s == '+' ? ' ' : *s;
		}
	}
	*o = 0;
}

static char *arg(struct req *r, const char *name, char *out, size_t n)
{
	size_t k = strlen(name);
	for (const char *p = r->query; p && *p; p = strchr(p, '&') ? strchr(p, '&') + 1 : NULL) {
		if (!strncmp(p, name, k) && p[k] == '=') {
			size_t l = strcspn(p + k + 1, "&");
			if (l >= n)
				return NULL;
			memcpy(out, p + k + 1, l);
			out[l] = 0;
			urldecode(out);
			return out;
		}
	}
	return NULL;
}

static void serve_static(struct conn *c, const char *path)
{
	char f[256];
	struct stat st;
	if (!strcmp(path, "/"))
		path = "/index.html";
	if (strstr(path, "..") || snprintf(f, sizeof f, "%s%s", docroot, path) >= (int)sizeof f) {
		reply(c, 400, "bad path");
		return;
	}
	int fd = open(f, O_RDONLY | O_CLOEXEC);
	if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode)) {
		if (fd >= 0)
			close(fd);
		reply(c, 404, "not found");
		return;
	}
	const char *e = strrchr(path, '.'), *t = "application/octet-stream";
	if (e)
		t = !strcmp(e, ".html") ? "text/html; charset=utf-8" : !strcmp(e, ".js") ? "text/javascript" :
			!strcmp(e, ".css") ? "text/css" : !strcmp(e, ".svg") ? "image/svg+xml" : t;
	head(c, 200, t, st.st_size, NULL);
	c->src = fd;
}

static void api_stat(struct conn *c)
{
	struct buf b = { 0 };
	struct sysinfo si;
	struct statvfs v;
	struct utsname u;
	char t[4096], *p;
	unsigned long total = 0, avail = 0;
	unsigned long long cpu[8] = { 0 }, all = 0;
	sysinfo(&si);
	uname(&u);
	slurp("/proc/meminfo", t, sizeof t);
	if ((p = strstr(t, "MemTotal:")))
		total = strtoul(p + 9, NULL, 10);
	if ((p = strstr(t, "MemAvailable:")))
		avail = strtoul(p + 13, NULL, 10);
	slurp("/proc/stat", t, sizeof t);
	sscanf(t, "cpu %llu %llu %llu %llu %llu %llu %llu %llu", cpu, cpu + 1, cpu + 2, cpu + 3,
	       cpu + 4, cpu + 5, cpu + 6, cpu + 7);
	for (int i = 0; i < 8; i++)
		all += cpu[i];
	bfmt(&b, "{\"up\":%ld,\"load\":[%.2f,%.2f,%.2f],\"mem\":[%lu,%lu],\"cpu\":[%llu,%llu],\"procs\":%d,\"time\":%lld",
	     (long)si.uptime, si.loads[0] / 65536.0, si.loads[1] / 65536.0, si.loads[2] / 65536.0,
	     total, avail, all - cpu[3] - cpu[4], all, si.procs, (long long)time(NULL));
	time_t tn = time(NULL);
	bfmt(&b, ",\"off\":%ld", (long)localtime(&tn)->tm_gmtoff);
	if (statvfs("/overlay", &v) && statvfs("/", &v))
		memset(&v, 0, sizeof v);
	bfmt(&b, ",\"fs\":[%llu,%llu]", (unsigned long long)v.f_blocks * v.f_frsize / 1024,
	     (unsigned long long)v.f_bavail * v.f_frsize / 1024);
	bstr(&b, ",\"host\":");
	bjson(&b, u.nodename);
	bstr(&b, ",\"kernel\":");
	bjson(&b, u.release);
	slurp("/etc/puppy-release", t, sizeof t);
	t[strcspn(t, "\n")] = 0;
	bstr(&b, ",\"ver\":");
	bjson(&b, t);
	slurp("/tmp/run/storage", t, sizeof t);
	t[strcspn(t, "\n")] = 0;
	bstr(&b, ",\"storage\":");
	bjson(&b, t);
	bstr(&b, ",\"net\":{");
	FILE *f = fopen("/proc/net/dev", "re");
	int n = 0;
	while (f && fgets(t, sizeof t, f)) {
		char name[32];
		unsigned long long rx, tx;
		if ((p = strchr(t, ':')) && sscanf(t, " %31[^:]", name) == 1 &&
		    sscanf(p + 1, "%llu %*u %*u %*u %*u %*u %*u %*u %llu", &rx, &tx) == 2 && strcmp(name, "lo")) {
			if (n++)
				bstr(&b, ",");
			bjson(&b, name);
			bfmt(&b, ":[%llu,%llu]", rx, tx);
		}
	}
	if (f)
		fclose(f);
	bstr(&b, "}}");
	reply_json(c, &b);
}

static void api_ps(struct conn *c)
{
	struct buf b = { 0 };
	DIR *d = opendir("/proc");
	struct dirent *e;
	int n = 0;
	bstr(&b, "[");
	while (d && (e = readdir(d))) {
		char p[64], t[512], cmd[128];
		if (!isdigit((unsigned char)e->d_name[0]))
			continue;
		snprintf(p, sizeof p, "/proc/%.16s/stat", e->d_name);
		if (slurp(p, t, sizeof t) <= 0)
			continue;
		char *l = strchr(t, '('), *r = strrchr(t, ')');
		char st;
		int ppid;
		unsigned long ut, stt;
		long rss;
		if (!l || !r || sscanf(r + 1, " %c %d %*d %*d %*d %*d %*u %*u %*u %*u %*u %lu %lu %*d %*d %*d %*d %*d %*d %*u %*u %ld",
				       &st, &ppid, &ut, &stt, &rss) != 5)
			continue;
		*r = 0;
		snprintf(p, sizeof p, "/proc/%.16s/cmdline", e->d_name);
		int k = slurp(p, cmd, sizeof cmd);
		for (int i = 0; i + 1 < k; i++)
			if (!cmd[i])
				cmd[i] = ' ';
		bfmt(&b, "%s[%s,%d,\"%c\",%ld,%lu,", n++ ? "," : "", e->d_name, ppid, st,
		     rss * (sysconf(_SC_PAGESIZE) / 1024), ut + stt);
		if (k > 0) {
			bjson(&b, cmd);
		} else {
			char kt[80];
			snprintf(kt, sizeof kt, "[%.64s]", l + 1);
			bjson(&b, kt);
		}
		bstr(&b, "]");
	}
	if (d)
		closedir(d);
	bstr(&b, "]");
	reply_json(c, &b);
}

static void api_ls(struct conn *c, const char *path)
{
	char real[PATH_MAX];
	struct buf b = { 0 };
	struct dirent *e;
	if (!realpath(path, real)) {
		reply_errno(c, errno);
		return;
	}
	DIR *d = opendir(real);
	if (!d) {
		reply_errno(c, errno);
		return;
	}
	bstr(&b, "{\"p\":");
	bjson(&b, real);
	bstr(&b, ",\"e\":[");
	int n = 0;
	while ((e = readdir(d)) && n < 2000) {
		struct stat s, l;
		if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, ".."))
			continue;
		if (fstatat(dirfd(d), e->d_name, &l, AT_SYMLINK_NOFOLLOW))
			continue;
		if (fstatat(dirfd(d), e->d_name, &s, 0))
			s = l;
		if (n++)
			bstr(&b, ",");
		bstr(&b, "[");
		bjson(&b, e->d_name);
		bfmt(&b, ",\"%c\",%lld,%lld,%d,%d]", S_ISDIR(s.st_mode) ? 'd' : S_ISREG(s.st_mode) ? 'f' : 'o',
		     (long long)s.st_size, (long long)s.st_mtime, s.st_mode & 07777, S_ISLNK(l.st_mode));
	}
	closedir(d);
	bstr(&b, "]}");
	reply_json(c, &b);
}

/* Programs: executables in the program folders. A "#: Title - text" (or
 * "--: ") comment near the top gives them a nice name in the menu. */
static void api_apps(struct conn *c)
{
	static const char *dirs[] = { "/root/bin" };
	struct buf b = { 0 };
	int n = 0;
	bstr(&b, "[");
	for (size_t i = 0; i < sizeof dirs / sizeof *dirs; i++) {
		DIR *d = opendir(dirs[i]);
		struct dirent *e;
		while (d && (e = readdir(d))) {
			char p[PATH_MAX], t[512], *q;
			struct stat s;
			snprintf(p, sizeof p, "%s/%s", dirs[i], e->d_name);
			if (e->d_name[0] == '.' || stat(p, &s) || !S_ISREG(s.st_mode) || !(s.st_mode & 0111))
				continue;
			slurp(p, t, sizeof t);
			q = strstr(t, "\n#: ");
			if (!q)
				q = strstr(t, "\n--: ");
			if (q) {
				q = strchr(q, ':') + 2;
				q[strcspn(q, "\r\n")] = 0;
			}
			bstr(&b, n++ ? ",[" : "[");
			bjson(&b, p);
			bstr(&b, ",");
			bjson(&b, q ? q : e->d_name);
			bstr(&b, "]");
		}
		if (d)
			closedir(d);
	}
	bstr(&b, "]");
	reply_json(c, &b);
}

static void api_leds(struct conn *c)
{
	struct buf b = { 0 };
	DIR *d = opendir("/sys/class/leds");
	struct dirent *e;
	int n = 0;
	bstr(&b, "[");
	while (d && (e = readdir(d))) {
		char p[300], t[1024], v[16];
		if (e->d_name[0] == '.')
			continue;
		snprintf(p, sizeof p, "/sys/class/leds/%.200s/trigger", e->d_name);
		slurp(p, t, sizeof t);
		snprintf(p, sizeof p, "/sys/class/leds/%.200s/brightness", e->d_name);
		slurp(p, v, sizeof v);
		char *q = strchr(t, '['), *z = q ? strchr(q, ']') : NULL;
		if (z)
			*z = 0;
		bstr(&b, n++ ? ",[" : "[");
		bjson(&b, e->d_name);
		bstr(&b, ",");
		bjson(&b, z ? q + 1 : "none");
		bfmt(&b, ",%d]", atoi(v));
	}
	if (d)
		closedir(d);
	bstr(&b, "]");
	reply_json(c, &b);
}

static void api_led(struct conn *c, struct req *r)
{
	static const char *ok[] = { "none", "timer", "heartbeat", "default-on", "phy0tpt", "switch0", "netdev" };
	char name[64], trig[32], v[16], p[160];
	int found = 0;
	if (!arg(r, "n", name, sizeof name) || strchr(name, '/') || name[0] == '.') {
		reply(c, 400, "bad led");
		return;
	}
	if (arg(r, "t", trig, sizeof trig)) {
		for (size_t i = 0; i < sizeof ok / sizeof *ok; i++)
			found |= !strcmp(trig, ok[i]);
		snprintf(p, sizeof p, "/sys/class/leds/%s/trigger", name);
		if (!found || spit(p, trig)) {
			reply(c, 400, "trigger not available");
			return;
		}
	}
	if (arg(r, "b", v, sizeof v)) {
		snprintf(p, sizeof p, "/sys/class/leds/%s/brightness", name);
		if (spit(p, atoi(v) ? "255" : "0")) {
			reply(c, 400, "cannot set led");
			return;
		}
	}
	reply(c, 200, "ok");
}

/* The settings file is sourced by shell scripts, so accept only KEY='value'. */
static int conf_ok(const char *s)
{
	while (*s) {
		const char *k = s;
		while (isupper((unsigned char)*s) || *s == '_' || (s > k && isdigit((unsigned char)*s)))
			s++;
		if (s == k || strncmp(s, "='", 2))
			return 0;
		for (s += 2; *s && *s != '\''; s++)
			if ((unsigned char)*s < 32 || *s == 127)
				return 0;
		if (*s != '\'' || s[1] != '\n')
			return 0;
		s += 2;
	}
	return 1;
}

static int rm_cb(const char *p, const struct stat *s, int t, struct FTW *f)
{
	(void)s; (void)t; (void)f;
	return remove(p);
}

static int too_many_fails(struct in_addr ip)
{
	for (int i = 0; i < 8; i++)
		if (fails[i].ip.s_addr == ip.s_addr && fails[i].n >= 5 && now() < fails[i].until)
			return 1;
	return 0;
}

static void note_fail(struct in_addr ip, int failed)
{
	int k = 0;
	for (int i = 0; i < 8; i++) {
		if (fails[i].ip.s_addr == ip.s_addr && fails[i].n) {
			k = i;
			break;
		}
		if (fails[i].until < fails[k].until)
			k = i;
	}
	if (fails[k].ip.s_addr != ip.s_addr || (fails[k].n >= 5 && now() >= fails[k].until))
		fails[k].n = 0;
	fails[k].ip = ip;
	fails[k].n = failed ? fails[k].n + 1 : 0;
	fails[k].until = failed ? now() + 30 : 0;
}

static void login_ok(struct conn *c)
{
	const char *t = new_session();
	char h[128];
	if (!t) {
		reply(c, 500, "no randomness yet, try again");
		return;
	}
	snprintf(h, sizeof h, "Set-Cookie: puppy=%s; Path=/; HttpOnly; SameSite=Strict\r\n", t);
	head(c, 200, "text/plain", 2, h);
	bstr(&c->out, "ok");
}

static void start_term(struct conn *c, struct req *r)
{
	char t[128], cmd[512], *x;
	uint8_t d[20];
	int n = 0;
	for (int i = 0; i < MAXCONN; i++)
		n += conns[i] && conns[i]->pty >= 0;
	/* only our own page may open a terminal */
	const char *o = r->origin ? strstr(r->origin, "://") : NULL;
	if (!o || !r->host || strcmp(o + 3, r->host)) {
		reply(c, 403, "wrong origin");
		return;
	}
	if (n >= MAXTERM) {
		reply(c, 429, "too many terminals");
		return;
	}
	if (snprintf(t, sizeof t, "%s258EAFA5-E914-47DA-95CA-C5AB0DC85B11", r->wskey) >= (int)sizeof t) {
		reply(c, 400, "bad key");
		return;
	}
	struct winsize w = { 24, 80, 0, 0 };
	char v[8];
	if (arg(r, "c", v, sizeof v) && atoi(v) > 0 && atoi(v) < 500)
		w.ws_col = atoi(v);
	if (arg(r, "r", v, sizeof v) && atoi(v) > 0 && atoi(v) < 300)
		w.ws_row = atoi(v);
	x = arg(r, "x", cmd, sizeof cmd);
	/* k=1: a plain socket instead of a terminal, for programs that talk to the desktop */
	int sv[2] = { -1, -1 }, raw = arg(r, "k", v, sizeof v) && x;
	pid_t pid;
	if (!raw) {
		pid = forkpty(&c->pty, NULL, NULL, &w);
	} else if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, sv)) {
		pid = -1;
	} else if ((pid = fork()) == 0) {
		setsid();
		dup2(sv[1], 0);
		dup2(sv[1], 1);
		dup2(sv[1], 2);
	} else {
		close(sv[1]);
		c->pty = sv[0];
		if (pid < 0)
			close(sv[0]);
	}
	if (pid < 0) {
		c->pty = -1;
		reply(c, 500, "cannot open a terminal");
		return;
	}
	if (pid == 0) {
		signal(SIGPIPE, SIG_DFL);
		setenv("TERM", "xterm-256color", 1);
		setenv("HOME", "/root", 1);
		setenv("USER", "root", 1);
		setenv("SHELL", "/bin/sh", 1);
		setenv("PATH", "/usr/sbin:/usr/bin:/sbin:/bin:/root/bin", 1);
		if (chdir("/root") && chdir("/"))
			_exit(1);
		if (x)
			execl(x, x, (char *)NULL);
		else
			execl("/bin/sh", "-sh", (char *)NULL);
		dprintf(2, "cannot run %s: %s\r\n", x ? x : "/bin/sh", strerror(errno));
		_exit(127);
	}
	nonblock(c->pty);
	c->pid = pid;
	c->ws = 1;
	sha1((uint8_t *)t, strlen(t), d);
	base64(d, 20, t);
	bfmt(&c->out, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n"
	     "Connection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", t);
}

static void handle(struct conn *c, struct req *r, char *body, size_t blen)
{
	char p[1024], q[1024], *h;
	int post = !strcmp(r->method, "POST"), get = !strcmp(r->method, "GET");
	const char *a = r->path;
	int s = r->cookie ? find_session(r->cookie) : -1;

	if (!get && !post) {
		reply(c, 400, "bad method");
		return;
	}
	if (strncmp(a, "/api/", 5) && strcmp(a, "/ws")) {
		if (get)
			serve_static(c, a);
		else
			reply(c, 400, "bad method");
		return;
	}
	/* cross-site pages cannot add this header, nor send the cookie */
	if (post && !r->puppy) {
		reply(c, 403, "missing X-Puppy header");
		return;
	}
	a += 5;
	if (!strcmp(r->path, "/ws"))
		a = "ws";

	/* --- allowed without a session --- */
	if (get && !strcmp(a, "hello")) {
		struct buf b = { 0 };
		struct utsname u;
		uname(&u);
		h = root_hash();
		bfmt(&b, "{\"auth\":%s,\"setup\":%s,\"host\":", s >= 0 ? "true" : "false",
		     h && !*h ? "true" : "false");
		bjson(&b, u.nodename);
		bstr(&b, "}");
		reply_json(c, &b);
		return;
	}
	if (post && (!strcmp(a, "login") || !strcmp(a, "setup"))) {
		int setup = a[0] == 's';
		h = root_hash();
		if (too_many_fails(c->peer)) {
			reply(c, 429, "Too many attempts. Wait 30 seconds.");
		} else if (setup) {
			if (!h || *h)
				reply(c, 403, "a password is already set");
			else if (blen < 6 || blen > 128 || strlen(body) != blen)
				reply(c, 400, "Use at least 6 characters.");
			else if (set_password(body))
				reply(c, 500, "could not save the password");
			else
				login_ok(c);
		} else if (blen <= 128 && check_password(body)) {
			note_fail(c->peer, 0);
			login_ok(c);
		} else {
			note_fail(c->peer, 1);
			reply(c, 403, "Wrong password.");
		}
		return;
	}
	if (s < 0) {
		reply(c, 401, "please log in");
		return;
	}

	/* --- everything below needs a session --- */
	if (!strcmp(a, "ws")) {
		if (r->wskey)
			start_term(c, r);
		else
			reply(c, 400, "not a websocket");
		return;
	}
	if (get) {
		if (!strcmp(a, "stat"))
			api_stat(c);
		else if (!strcmp(a, "ps"))
			api_ps(c);
		else if (!strcmp(a, "apps"))
			api_apps(c);
		else if (!strcmp(a, "leds"))
			api_leds(c);
		else if (!strcmp(a, "ports"))
			reply_cmd(c, "ports", NULL, "text/plain", NULL);
		else if (!strcmp(a, "netinfo"))
			reply_cmd(c, "netinfo", NULL, "text/plain", NULL);
		else if (!strcmp(a, "backup"))
			reply_cmd(c, "backup", NULL, "application/gzip",
				  "Content-Disposition: attachment; filename=\"puppy-backup.tar.gz\"\r\n");
		else if (!strcmp(a, "ls") && arg(r, "p", p, sizeof p))
			api_ls(c, p);
		else if (!strcmp(a, "conf")) {
			struct buf b = { 0 };
			static char t[8192];
			slurp(conffile, t, sizeof t);
			bjson(&b, t);
			reply_json(c, &b);
		} else if (!strcmp(a, "get") && arg(r, "p", p, sizeof p)) {
			struct stat st;
			int fd = open(p, O_RDONLY | O_NONBLOCK | O_CLOEXEC);
			if (fd < 0) {
				reply_errno(c, errno);
			} else if (fstat(fd, &st) || !S_ISREG(st.st_mode)) {
				close(fd);
				reply(c, 400, "not a regular file");
			} else {
				/* files in /proc and /sys claim to be empty */
				head(c, 200, arg(r, "dl", q, sizeof q) ? "application/octet-stream" : "text/plain; charset=utf-8",
				     st.st_size ? (long long)st.st_size : -1, NULL);
				c->src = fd;
			}
		} else
			reply(c, 404, "no such call");
		return;
	}
	if (!strcmp(a, "logout")) {
		sess[s].tok[0] = 0;
		sess[s].last = 0;
		reply(c, 200, "ok");
	} else if (!strcmp(a, "passwd")) {
		char *nl = strchr(body, '\n');
		if (!nl || strlen(body) != blen || blen > 260) {
			reply(c, 400, "bad request");
			return;
		}
		*nl++ = 0;
		if (too_many_fails(c->peer))
			reply(c, 429, "Too many attempts. Wait 30 seconds.");
		else if (!check_password(body)) {
			note_fail(c->peer, 1);
			reply(c, 403, "The current password is wrong.");
		} else if (strlen(nl) < 6 || strlen(nl) > 128 || strchr(nl, '\n'))
			reply(c, 400, "Use at least 6 characters.");
		else if (set_password(nl))
			reply(c, 500, "could not save the password");
		else {
			for (int i = 0; i < MAXSESS; i++)
				if (i != s)
					sess[i].tok[0] = 0, sess[i].last = 0;
			reply(c, 200, "ok");
		}
	} else if (!strcmp(a, "kill") && arg(r, "pid", p, sizeof p)) {
		int sig = arg(r, "s", q, sizeof q) ? atoi(q) : SIGTERM, pid = atoi(p);
		if (pid < 2 || pid == getpid())
			reply(c, 400, "that one is off limits");
		else if (kill(pid, sig))
			reply_errno(c, errno);
		else
			reply(c, 200, "ok");
	} else if (!strcmp(a, "led")) {
		api_led(c, r);
	} else if (!strcmp(a, "conf")) {
		if (strlen(body) != blen || !conf_ok(body))
			reply(c, 400, "bad settings");
		else if (replace_file(conffile, body, blen, 0600))
			reply_errno(c, errno);
		else
			reply(c, 200, "ok");
	} else if (!strcmp(a, "run") && arg(r, "a", p, sizeof p)) {
		static const char *ok[] = { "net", "time", "reboot", "poweroff", "reset", "checkfw", "upgrade", "restore" };
		for (size_t i = 0; i < sizeof ok / sizeof *ok; i++)
			if (!strcmp(p, ok[i])) {
				reply_cmd(c, ok[i], NULL, "text/plain", NULL);
				return;
			}
		reply(c, 400, "no such action");
	} else if (arg(r, "p", p, sizeof p) && p[0] == '/') {
		int e = 0;
		if (!strcmp(a, "mkdir"))
			e = mkdir(p, 0755);
		else if (!strcmp(a, "rm"))
			e = p[strspn(p, "/")] ? nftw(p, rm_cb, 8, FTW_DEPTH | FTW_PHYS | FTW_MOUNT) : (errno = EPERM, -1);
		else if (!strcmp(a, "chmod") && arg(r, "m", q, sizeof q))
			e = chmod(p, strtol(q, NULL, 8) & 07777);
		else if (!strcmp(a, "mv") && arg(r, "to", q, sizeof q))
			e = access(q, F_OK) == 0 ? (errno = EEXIST, -1) : rename(p, q);
		else {
			reply(c, 404, "no such call");
			return;
		}
		if (e)
			reply_errno(c, errno);
		else
			reply(c, 200, "ok");
	} else {
		reply(c, 404, "no such call");
	}
}

/* PUT /api/put?p=FILE: stream the body into a temp file, then rename */
static void begin_upload(struct conn *c, struct req *r)
{
	char p[1024];
	struct stat st;
	if (!r->cookie || find_session(r->cookie) < 0) {
		reply(c, 401, "please log in");
		return;
	}
	if (!r->puppy || strcmp(r->path, "/api/put") || r->len < 0 || !arg(r, "p", p, sizeof p) || p[0] != '/') {
		reply(c, 400, "bad upload");
		return;
	}
	/* write through symlinks rather than replacing them */
	char *real = realpath(p, NULL);
	c->updst = real ? real : strdup(p);
	if (!c->updst || asprintf(&c->uptmp, "%s.part", c->updst) < 0) {
		c->uptmp = NULL;
		reply(c, 500, "out of memory");
		return;
	}
	mode_t m = !stat(c->updst, &st) ? st.st_mode & 0777 : 0644;
	if (!stat(c->updst, &st) && !S_ISREG(st.st_mode)) {
		reply(c, 400, "not a regular file");
		return;
	}
	unlink(c->uptmp);
	c->up = open(c->uptmp, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, m);
	if (c->up < 0) {
		reply_errno(c, errno);
		return;
	}
	c->uprem = r->len;
}

static void end_upload(struct conn *c, int err)
{
	if (c->up < 0)
		return;
	if (!err && fsync(c->up))
		err = errno;
	if (close(c->up) && !err)
		err = errno;
	c->up = -1;
	if (!err && rename(c->uptmp, c->updst))
		err = errno;
	if (err) {
		unlink(c->uptmp);
		reply(c, 500, strerror(err));
	} else {
		reply(c, 200, "ok");
	}
}

static void feed_upload(struct conn *c, const char *d, size_t n)
{
	if (n > c->uprem)
		n = c->uprem;
	while (n) {
		ssize_t w = write(c->up, d, n);
		if (w <= 0) {
			end_upload(c, w ? errno : ENOSPC);
			return;
		}
		d += w;
		n -= w;
		c->uprem -= w;
	}
	if (!c->uprem)
		end_upload(c, 0);
}

/* returns 1 when a whole request was consumed */
static int parse_http(struct conn *c)
{
	c->in[c->inlen] = 0;
	char *end = strstr(c->in, "\r\n\r\n");
	if (!end) {
		if (c->inlen >= INCAP)
			reply(c, 413, "headers too large");
		return 0;
	}
	/* look at the length before touching the buffer */
	long long len = 0;
	for (char *l = c->in; l < end; l = strstr(l, "\r\n") + 2)
		if (!strncasecmp(l, "Content-Length:", 15))
			len = strtoll(l + 15, NULL, 10);
	size_t hl = end + 4 - c->in, have = c->inlen - hl;
	int put = !strncmp(c->in, "PUT ", 4);
	if (len < 0 || (!put && (size_t)len > INCAP - hl)) {
		reply(c, 413, "request too large");
		return 1;
	}
	if (!put && have < (size_t)len)
		return 0;

	struct req r = { .len = len };
	*end = 0;
	char *line = c->in, *next;
	r.method = line;
	next = strstr(line, "\r\n");
	if (next)
		*next = 0, next += 2;
	char *sp = strchr(line, ' ');
	if (!sp) {
		reply(c, 400, "bad request");
		return 1;
	}
	*sp = 0;
	r.path = sp + 1;
	if ((sp = strchr(r.path, ' ')))
		*sp = 0;
	if ((r.query = strchr(r.path, '?')))
		*r.query++ = 0;
	while (next && *next) {
		line = next;
		if ((next = strstr(line, "\r\n")))
			*next = 0, next += 2;
		char *v = strchr(line, ':');
		if (!v)
			continue;
		*v++ = 0;
		v += strspn(v, " \t");
		if (!strcasecmp(line, "Cookie"))
			r.cookie = v;
		else if (!strcasecmp(line, "Host"))
			r.host = v;
		else if (!strcasecmp(line, "Origin"))
			r.origin = v;
		else if (!strcasecmp(line, "Sec-WebSocket-Key"))
			r.wskey = v;
		else if (!strcasecmp(line, "X-Puppy"))
			r.puppy = 1;
	}
	char *body = end + 4;
	if (put) {
		begin_upload(c, &r);
		if (c->up >= 0)
			feed_upload(c, body, have);
		c->inlen = 0;
		return 1;
	}
	body[len] = 0;
	handle(c, &r, body, len);
	c->inlen = 0;
	return 1;
}

/* ---------------------------------------------------------- websockets */

static void ws_send(struct conn *c, int op, const void *d, size_t n)
{
	uint8_t h[4] = { 0x80 | op, n < 126 ? n : 126, n >> 8, n };
	badd(&c->out, h, n < 126 ? 2 : 4);
	badd(&c->out, d, n);
}

static void parse_ws(struct conn *c)
{
	uint8_t *b = (uint8_t *)c->in;
	while (c->inlen >= 6 && !c->closing) {
		size_t n = b[1] & 127, h = 2;
		if (!(b[1] & 128) || n == 127) {
			c->closing = 1;
			return;
		}
		if (n == 126) {
			n = b[2] << 8 | b[3];
			h = 4;
		}
		if (h + 4 + n > INCAP) {
			c->closing = 1;
			return;
		}
		if (c->inlen < h + 4 + n)
			return;
		uint8_t *m = b + h, *d = m + 4;
		for (size_t i = 0; i < n; i++)
			d[i] ^= m[i & 3];
		int op = b[0] & 15;
		if (op == 8) {
			ws_send(c, 8, d, n < 2 ? 0 : 2);
			c->closing = 1;
		} else if (op == 9) {
			ws_send(c, 10, d, n);
		} else if ((op == 1 || op == 2) && n && c->pty >= 0) {
			if (d[0] == 0) {
				/* a full pty just drops input, like a real line */
				ssize_t w = write(c->pty, d + 1, n - 1);
				(void)w;
			} else if (d[0] == 1 && n == 5) {
				struct winsize w = { d[3] << 8 | d[4], d[1] << 8 | d[2], 0, 0 };
				if (w.ws_col && w.ws_row)
					ioctl(c->pty, TIOCSWINSZ, &w);
			}
		}
		c->inlen -= h + 4 + n;
		memmove(b, b + h + 4 + n, c->inlen);
	}
}

/* ----------------------------------------------------------------- dns */

static struct { int fd; struct sockaddr_in who; uint16_t id, sent; time_t t; } dq[MAXDNS];

static struct in_addr upstream(void)
{
	char t[512], ip[32];
	struct in_addr a = { 0 };
	slurp("/tmp/resolv.conf", t, sizeof t);
	for (char *p = t; (p = strstr(p, "nameserver ")); p += 11)
		if (sscanf(p + 11, "%31s", ip) == 1 && inet_aton(ip, &a) && a.s_addr != lanip.s_addr &&
		    (ntohl(a.s_addr) >> 24) != 127)
			return a;
	a.s_addr = 0;
	return a;
}

static void dns_query(int fd)
{
	uint8_t q[600];
	struct sockaddr_in who;
	socklen_t sl = sizeof who;
	ssize_t n = recvfrom(fd, q, 512, 0, (void *)&who, &sl);
	if (n < 17 || q[2] & 0x80)
		return;
	/* our own name? */
	char name[128] = "";
	size_t i = 12, k = 0;
	while (i < (size_t)n && q[i] && q[i] < 64 && i + 1 + q[i] < (size_t)n && k + q[i] + 2 < sizeof name) {
		if (k)
			name[k++] = '.';
		for (int j = 1; j <= q[i]; j++)
			name[k++] = tolower(q[i + j]);
		i += q[i] + 1;
	}
	name[k] = 0;
	char *dot = strchr(name, '.');
	int local = dot && !strcmp(dot, ".lan");
	if (local)
		*dot = 0;
	struct utsname u;
	uname(&u);
	int mine = (!dot || local) && (!strcasecmp(name, u.nodename) || !strcmp(name, "puppy"));
	if (q[i] == 0 && i + 5 <= (size_t)n && (mine || local)) {
		size_t e = i + 5;
		int type = q[i + 1] << 8 | q[i + 2];
		q[2] = 0x84 | (q[2] & 1);
		q[3] = mine ? 0x80 : 0x83;
		memset(q + 6, 0, 6);
		if (mine && type == 1) {
			static const uint8_t rr[] = { 0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4 };
			q[7] = 1;
			memcpy(q + e, rr, sizeof rr);
			memcpy(q + e + sizeof rr, &lanip, 4);
			e += sizeof rr + 4;
		}
		sendto(fd, q, e, MSG_DONTWAIT, (void *)&who, sl);
		return;
	}
	struct sockaddr_in up = { .sin_family = AF_INET, .sin_port = htons(53), .sin_addr = upstream() };
	k = 0;
	for (i = 0; i < MAXDNS; i++) {
		if (dq[i].fd < 0) {
			k = i;
			break;
		}
		if (dq[i].t < dq[k].t)
			k = i;
	}
	if (!up.sin_addr.s_addr) {
		q[2] |= 0x80;
		q[3] = 0x82;	/* SERVFAIL */
		sendto(fd, q, n, MSG_DONTWAIT, (void *)&who, sl);
		return;
	}
	if (dq[k].fd >= 0)
		close(dq[k].fd);
	/* a fresh socket per query gives a random source port */
	dq[k].fd = socket(AF_INET, SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
	if (dq[k].fd < 0)
		return;
	uint16_t id;
	if (getrandom(&id, 2, GRND_NONBLOCK) != 2)
		id = random();
	memcpy(&dq[k].id, q, 2);
	memcpy(q, &id, 2);
	dq[k].sent = id;
	dq[k].who = who;
	dq[k].t = now();
	if (connect(dq[k].fd, (void *)&up, sizeof up) || send(dq[k].fd, q, n, 0) != n) {
		close(dq[k].fd);
		dq[k].fd = -1;
	}
}

static void dns_answer(int fd, int k)
{
	uint8_t q[1500];
	ssize_t n = recv(dq[k].fd, q, sizeof q, 0);
	if (n >= 12 && memcmp(q, &dq[k].sent, 2))
		return;		/* forged or stale: keep waiting for the real one */
	if (n >= 12) {
		memcpy(q, &dq[k].id, 2);
		sendto(fd, q, n, MSG_DONTWAIT, (void *)&dq[k].who, sizeof dq[k].who);
	}
	close(dq[k].fd);
	dq[k].fd = -1;
}

/* ----------------------------------------------------------- main loop */

static void drop(int i)
{
	struct conn *c = conns[i];
	if (c->fd >= 0)
		close(c->fd);
	if (c->src >= 0)
		close(c->src);
	if (c->pty >= 0) {
		close(c->pty);	/* the shell gets SIGHUP */
		kill(c->pid, SIGHUP);
	}
	if (c->up >= 0) {
		close(c->up);
		unlink(c->uptmp);
	}
	free(c->uptmp);
	free(c->updst);
	bfree(&c->out);
	free(c);
	conns[i] = NULL;
}

static void accept_one(int lfd)
{
	struct sockaddr_in a;
	socklen_t l = sizeof a;
	int fd = accept4(lfd, (void *)&a, &l, SOCK_NONBLOCK | SOCK_CLOEXEC), i, one = 1;
	if (fd < 0)
		return;
	for (i = 0; i < MAXCONN && conns[i]; i++)
		;
	struct conn *c = i < MAXCONN ? calloc(1, sizeof *c) : NULL;
	if (!c) {
		close(fd);
		return;
	}
	setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
	/* notice browsers that vanished, so their terminals are freed */
	setsockopt(fd, SOL_SOCKET, SO_KEEPALIVE, &one, sizeof one);
	setsockopt(fd, IPPROTO_TCP, TCP_KEEPIDLE, &(int){ 30 }, sizeof(int));
	setsockopt(fd, IPPROTO_TCP, TCP_KEEPINTVL, &(int){ 10 }, sizeof(int));
	setsockopt(fd, IPPROTO_TCP, TCP_KEEPCNT, &(int){ 3 }, sizeof(int));
	setsockopt(fd, IPPROTO_TCP, TCP_USER_TIMEOUT, &(int){ 60000 }, sizeof(int));
	c->fd = fd;
	c->peer = a.sin_addr;
	c->src = c->up = c->pty = -1;
	c->last = now();
	conns[i] = c;
}

/* flush pending output; returns -1 if the connection is finished */
static int flush_out(struct conn *c)
{
	while (c->outoff < c->out.len) {
		ssize_t w = send(c->fd, c->out.p + c->outoff, c->out.len - c->outoff, MSG_NOSIGNAL);
		if (w < 0)
			return errno == EAGAIN || errno == EINTR ? 0 : -1;
		c->outoff += w;
		c->last = now();
	}
	c->out.len = c->outoff = 0;
	if (c->out.cap > OUTHIGH)
		bfree(&c->out);
	return c->closing && c->src < 0 && c->up < 0 ? -1 : 0;
}

static void pump_src(struct conn *c)
{
	char t[4096];
	while (c->src >= 0 && c->out.len - c->outoff < OUTHIGH / 2) {
		ssize_t n = read(c->src, t, sizeof t);
		if (n < 0 && errno == EAGAIN)
			return;
		if (n <= 0) {
			close(c->src);
			c->src = -1;
			return;
		}
		badd(&c->out, t, n);
	}
}

static int listener(int type, int p)
{
	int fd = socket(AF_INET, type | SOCK_NONBLOCK | SOCK_CLOEXEC, 0), one = 1;
	struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = htons(p) };
	setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
	if (iface && setsockopt(fd, SOL_SOCKET, SO_BINDTODEVICE, iface, strlen(iface) + 1)) {
		perror(iface);
		exit(1);
	}
	if (bind(fd, (void *)&a, sizeof a) || (type == SOCK_STREAM && listen(fd, 16))) {
		perror("bind");
		exit(1);
	}
	return fd;
}

static void tick(void)
{
	static time_t held;
	char t[8];
	if (button) {
		slurp(button, t, sizeof t);
		if (t[0] != '0')
			held = 0;
		else if (!held)
			held = now();
		else if (now() - held >= 10) {
			held = now() + 3600;
			if (fork() == 0) {
				setsid();
				execl(puppycmd, "puppy", "reset", (char *)NULL);
				_exit(127);
			}
		}
	}
	for (int i = 0; i < MAXDNS; i++)
		if (dq[i].fd >= 0 && now() - dq[i].t > 10) {
			close(dq[i].fd);
			dq[i].fd = -1;
		}
	if (iface) {	/* follow address changes */
		struct ifreq r = { 0 };
		int s = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
		snprintf(r.ifr_name, sizeof r.ifr_name, "%s", iface);
		if (s >= 0 && !ioctl(s, SIOCGIFADDR, &r))
			lanip = ((struct sockaddr_in *)&r.ifr_addr)->sin_addr;
		if (s >= 0)
			close(s);
	}
}

int main(int argc, char **argv)
{
	int o, dns = 0;
	while ((o = getopt(argc, argv, "p:i:r:c:s:b:x:d:")) != -1) {
		switch (o) {
		case 'p': port = atoi(optarg); break;
		case 'i': iface = optarg; break;
		case 'r': docroot = optarg; break;
		case 'c': conffile = optarg; break;
		case 's': shadow = optarg; break;
		case 'b': button = optarg; break;
		case 'x': puppycmd = optarg; break;
		case 'd': dns = 1; dnsport = atoi(optarg); break;
		default:
			fprintf(stderr, "usage: puppyd [-p port] [-i iface] [-r docroot] [-d dnsport] [-b gpio value file]\n"
				"              [-c settings] [-s shadow] [-x puppy command]\n");
			return 1;
		}
	}
	signal(SIGPIPE, SIG_IGN);
	inet_aton("127.0.0.1", &lanip);
	for (int i = 0; i < MAXDNS; i++)
		dq[i].fd = -1;
	int lfd = listener(SOCK_STREAM, port), dfd = dns ? listener(SOCK_DGRAM, dnsport) : -1;
	time_t last = 0;
	tick();

	for (;;) {
		struct pollfd pf[2 + MAXCONN * 2 + MAXDNS];
		struct { int kind, i; } who[2 + MAXCONN * 2 + MAXDNS];
		int n = 0;
#define WATCH(f, ev, k, idx) (pf[n] = (struct pollfd){ f, ev, 0 }, who[n].kind = k, who[n].i = idx, n++)
		WATCH(lfd, POLLIN, 0, 0);
		if (dfd >= 0)
			WATCH(dfd, POLLIN, 1, 0);
		for (int i = 0; i < MAXCONN; i++) {
			struct conn *c = conns[i];
			if (!c)
				continue;
			size_t pend = c->out.len - c->outoff;
			WATCH(c->fd, (!c->closing || c->up >= 0 ? POLLIN : 0) | (pend || c->closing ? POLLOUT : 0), 2, i);
			if (c->src >= 0 && pend < OUTHIGH / 2)
				WATCH(c->src, POLLIN, 3, i);
			if (c->pty >= 0 && pend < OUTHIGH)
				WATCH(c->pty, POLLIN, 4, i);
			/* nothing to send but a source is still open: wait for the source */
			if (c->closing && !pend && c->src >= 0)
				pf[n - 2 >= 0 && who[n - 1].kind == 3 ? n - 2 : n - 1].events = 0;
		}
		for (int i = 0; i < MAXDNS; i++)
			if (dq[i].fd >= 0)
				WATCH(dq[i].fd, POLLIN, 5, i);
		poll(pf, n, 1000);

		while (waitpid(-1, NULL, WNOHANG) > 0)
			;
		if (now() != last) {
			last = now();
			tick();
		}
		for (int j = 0; j < n; j++) {
			int i = who[j].i, ev = pf[j].revents;
			struct conn *c = who[j].kind >= 2 && who[j].kind <= 4 ? conns[i] : NULL;
			if (!ev)
				continue;
			switch (who[j].kind) {
			case 0:
				accept_one(lfd);
				break;
			case 1:
				dns_query(dfd);
				break;
			case 5:
				dns_answer(dfd, i);
				break;
			case 2:
				if (!c)
					break;
				if (ev & POLLIN) {
					char t[4096];
					size_t room = c->up >= 0 ? sizeof t : INCAP - c->inlen;
					ssize_t r = recv(c->fd, c->up >= 0 ? t : c->in + c->inlen, room, 0);
					if (r <= 0 && !(r < 0 && errno == EAGAIN)) {
						drop(i);
						break;
					}
					if (r > 0) {
						c->last = now();
						if (c->up >= 0) {
							feed_upload(c, t, r);
						} else {
							c->inlen += r;
							if (!c->ws)
								parse_http(c);
							else
								parse_ws(c);
						}
					}
				} else if (ev & (POLLERR | POLLHUP | POLLNVAL)) {
					drop(i);
					break;
				}
				if (c->out.bad || flush_out(c) < 0)
					drop(i);
				break;
			case 3:
				if (c && c->src >= 0)
					pump_src(c);
				if (c && (c->out.bad || flush_out(c) < 0))
					drop(i);
				break;
			case 4:
				if (c && c->pty >= 0) {
					static char t[16384];
					ssize_t r = read(c->pty, t, sizeof t);
					if (r > 0) {
						ws_send(c, 2, t, r);
					} else if (!(r < 0 && errno == EAGAIN)) {
						close(c->pty);
						c->pty = -1;
						ws_send(c, 8, "\x03\xe8", 2);
						c->closing = 1;
					}
					if (c->out.bad || flush_out(c) < 0)
						drop(i);
				}
				break;
			}
		}
		/* idle connections that never sent a request, or stopped reading */
		for (int i = 0; i < MAXCONN; i++)
			if (conns[i] && !conns[i]->ws && conns[i]->src < 0 && now() - conns[i]->last > 30)
				drop(i);
	}
}
