/**
 * Arguments joined into one Windows command line, quoted so the program reads back exactly the
 * same arguments (the rules of CommandLineToArgvW and the C runtime). A shortcut (.lnk) stores its
 * arguments as one string like this.
 */
export function windowsCommandLine(args: string[]): string {
  return args
    .map((a) => {
      if (a !== '' && !/[\s"]/.test(a)) return a;
      // Backslashes are literal except before a quote, where each one must be doubled.
      return `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
    })
    .join(' ');
}
