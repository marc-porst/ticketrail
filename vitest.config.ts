import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    // no test may start the real Claude Code: a named binary that is missing is never replaced by another
    env: { TICKETRAIL_CLAUDE_BIN: '/nonexistent/claude' },
    environmentMatchGlobs: [['test/*.test.tsx', 'jsdom']],
  },
});
