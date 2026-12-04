import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:3001',
      '/art': 'http://localhost:3001',   // card artwork from the server's art/ folder
      '/ws': {
        target: 'ws://localhost:3001',
        ws: true,
      }
    }
  },
  build: {
    outDir: 'dist',
    rollupOptions: {
      output: {
        // Split the heavyweight animation libraries out of the single app chunk so
        // the core game bundle stays small and these cache independently of app code.
        manualChunks: {
          react: ['react', 'react-dom'],
          motion: ['motion'],
          particles: ['@tsparticles/react', '@tsparticles/slim', '@tsparticles/engine'],
          anime: ['animejs'],
        },
      },
    },
  }
})
