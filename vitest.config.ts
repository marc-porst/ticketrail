import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// run from a session the board started, the tests must not take themselves for that session
for (const name of ['TICKETRAIL_FOLDER_SESSION', 'TICKETRAIL_FOLDER_RIGHTS', 'TICKETRAIL_FOLDER_RUN']) delete process.env[name];

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    // no test may start the real Claude Code: a named binary that is missing is never replaced by another
    env: { TICKETRAIL_CLAUDE_BIN: '/nonexistent/claude' },
    environmentMatchGlobs: [['test/*.test.tsx', 'jsdom']],
  },
});
