import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';

const htmlPages = [
  'index.html',
  'splash.html',
  'welcome.html',
  'role-selection.html',
  'login.html',
  'register.html',
  'home.html',
  'victim-dashboard.html',
  'rescuer-dashboard.html',
  'volunteer-dashboard.html',
  'admin-dashboard.html',
  'messages.html',
  'profile.html',
  'emergency-details.html',
];

const rootDir = import.meta.dirname;
const input: Record<string, string> = {};
for (const file of htmlPages) {
  const name = file.replace(/\.html$/, '');
  input[name] = path.resolve(rootDir, file);
}

export default defineConfig(() => {
  return {
    plugins: [
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) return;
          const distDir = path.resolve(rootDir, 'dist');
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    optimizeDeps: {
      include: ['firebase/app', 'firebase/auth', 'firebase/firestore', 'leaflet'],
    },
    build: {
      rollupOptions: {
        input,
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
