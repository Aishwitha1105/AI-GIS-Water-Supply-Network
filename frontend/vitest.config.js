
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],

  test: {
    environment: 'jsdom',

    include: [
      'tests-ui/**/*.test.jsx',
    ],

    setupFiles: [
      './tests-ui/setup.js',
    ],

    globals: false,

    clearMocks: true,
    restoreMocks: true,

    testTimeout: 5000,
  },
})
