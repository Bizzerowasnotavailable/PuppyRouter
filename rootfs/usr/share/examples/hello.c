/* Build on your PC with sdk/puppycc from the PuppyRouter repository:
 *   sdk/puppycc hello.c -o hello
 * then drop "hello" into /root/bin with the Files app. */
#include <stdio.h>
#include <sys/utsname.h>
int main(void)
{
	struct utsname u;
	uname(&u);
	printf("Hello from a %s running %s %s!\n", u.machine, u.sysname, u.release);
	return 0;
}
