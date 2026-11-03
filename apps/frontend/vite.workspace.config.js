import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const dependencyRoot = process.env.WORKSPACE_DEPENDENCY_ROOT;
export default {
  root,
  base: '/workspace/',
  publicDir: false,
  envDir: false,
  resolve: {
    alias: dependencyRoot
      ? {
          react: path.join(dependencyRoot, 'react'),
          'react-dom': path.join(dependencyRoot, 'react-dom'),
        }
      : {},
  },
  build: {
    outDir: process.env.WORKSPACE_OUT_DIR || 'workspace-dist',
    emptyOutDir: false,
    sourcemap: false,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: {
      input: path.join(root, 'workspace.html'),
      output: {
        entryFileNames: 'assets/workspace.js',
        chunkFileNames: 'assets/disallowed-[name].js',
        assetFileNames: 'assets/workspace.[ext]',
        inlineDynamicImports: true,
      },
    },
  },
};
