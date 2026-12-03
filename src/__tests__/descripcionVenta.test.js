import { describe, it, expect } from 'vitest';
import { normalizarDescripcionVenta } from '../utils/descripcionVenta';

describe('normalizarDescripcionVenta', () => {
    it('devuelve undefined si está vacío o solo espacios', () => {
        expect(normalizarDescripcionVenta('')).toBeUndefined();
        expect(normalizarDescripcionVenta('   ')).toBeUndefined();
        expect(normalizarDescripcionVenta(null)).toBeUndefined();
        expect(normalizarDescripcionVenta(undefined)).toBeUndefined();
    });

    it('recorta espacios alrededor del texto', () => {
        expect(normalizarDescripcionVenta('  nota de entrega  ')).toBe('nota de entrega');
    });

    it('conserva texto multilínea útil', () => {
        expect(normalizarDescripcionVenta('Regalo\npara Ana')).toBe('Regalo\npara Ana');
    });

    it('convierte números a texto', () => {
        expect(normalizarDescripcionVenta(123)).toBe('123');
    });
});
