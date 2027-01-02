/**
 * Runs the command like tools/connect.ts does, but against the fake server.
 * The addresses come in through this test file only: tools/ has no option or
 * environment variable for them. Argument: the deps as JSON.
 */
import { spawn } from 'node:child_process';
import { connectAndReport, showAddress } from '../../../tools/connect.ts';

const { services, claudeToken, ...deps } = JSON.parse(process.argv[2] ?? '');
process.exit(
  await connectAndReport(services, {
    open: (url: string) => {
      showAddress(url);
      spawn('fake-person', [url], { stdio: 'ignore' });
    },
    port: 0,
    ...deps,
    // Without a token the real hidden prompt is used.
    ...(claudeToken && { readToken: async () => claudeToken }),
  }),
);
