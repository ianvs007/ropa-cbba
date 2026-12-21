import { defineConfig } from 'vitest/config';

export default defineConfig({
    // stockSucursales.test.jsx carga el código real de ../tienda-virtual (fuera de esta carpeta).
    server: { fs: { strict: false } },
    test: {
        environment: 'node',
        include: ['src/__tests__/**/*.test.{js,jsx,ts,tsx}'],
        reporters: ['verbose'],
    },
});
