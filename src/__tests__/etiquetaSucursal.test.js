import { describe, it, expect } from 'vitest';
import { formatearSucursalEtiqueta } from '../utils/etiquetaSucursal';

describe('formatearSucursalEtiqueta', () => {
    it('abreviado SUCURSAL al inicio como S. y deja el resto', () => {
        expect(formatearSucursalEtiqueta('SUCURSAL CENTRO')).toBe('S. CENTRO');
        expect(formatearSucursalEtiqueta('Sucursal Centro')).toBe('S. Centro');
        expect(formatearSucursalEtiqueta('sucursal 1')).toBe('S. 1');
        expect(formatearSucursalEtiqueta('  SUCURSAL 2  ')).toBe('S. 2');
    });

    it('si no dice sucursal, antepone S. al nombre completo', () => {
        expect(formatearSucursalEtiqueta('TIENDA PRINCIPAL')).toBe('S. TIENDA PRINCIPAL');
        expect(formatearSucursalEtiqueta('CENTRAL')).toBe('S. CENTRAL');
        expect(formatearSucursalEtiqueta('Plaza Colón')).toBe('S. Plaza Colón');
    });

    it('no duplica S. si el nombre ya viene abreviado', () => {
        expect(formatearSucursalEtiqueta('S. CENTRO')).toBe('S. CENTRO');
        expect(formatearSucursalEtiqueta('s. 1')).toBe('S. 1');
    });

    it('devuelve vacío si no hay nombre', () => {
        expect(formatearSucursalEtiqueta('')).toBe('');
        expect(formatearSucursalEtiqueta(null)).toBe('');
        expect(formatearSucursalEtiqueta(undefined)).toBe('');
        expect(formatearSucursalEtiqueta('   ')).toBe('');
    });

    it('si solo dice SUCURSAL, queda S.', () => {
        expect(formatearSucursalEtiqueta('SUCURSAL')).toBe('S.');
        expect(formatearSucursalEtiqueta('sucursal')).toBe('S.');
    });
});
