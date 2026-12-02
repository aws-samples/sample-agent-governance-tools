import {createRequire} from 'node:module';

const require = createRequire(new URL('../package.json', import.meta.url));

// Test fixtures may load these installed modules only. New imports require an
// explicit fixture update instead of falling through to arbitrary require().
export function externalModule(id) {
  switch (id) {
    case 'node:crypto': return require('node:crypto');
    case 'react': return require('react');
    case 'react/jsx-runtime': return require('react/jsx-runtime');
    case 'react-dom': return require('react-dom');
    case 'react-dom/server': return require('react-dom/server');
    case 'next/server': return require('next/server');
    case 'next/link': return require('next/link');
    case 'next-intl': return require('next-intl');
    case 'swr': return require('swr');
    default: throw new Error(`Unexpected external test dependency: ${id}`);
  }
}
