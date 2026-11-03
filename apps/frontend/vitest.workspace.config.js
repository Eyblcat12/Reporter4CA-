import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.dirname(fileURLToPath(import.meta.url));
const deps = process.env.WORKSPACE_DEPENDENCY_ROOT;
export default {
  root,
  resolve: {
    alias: deps
      ? {
          react: path.join(deps, 'react'),
          'react-dom': path.join(deps, 'react-dom'),
          '@testing-library/react': path.join(deps, '@testing-library/react/dist/index.js'),
        }
      : {},
  },
  test: {
    environment: 'jsdom',
    include: ['src/features/case-workspace/*.test.{js,jsx}'],
    globals: true,
    css: false,
  },
};
