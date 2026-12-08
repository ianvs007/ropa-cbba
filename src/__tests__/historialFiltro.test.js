import { describe, it, expect } from 'vitest';
import {
    normalizarNombreUsuario,
    perteneceAlUsuarioHistorial,
    ventaVisibleParaUsuario,
    abonoVisibleParaUsuario,
} from '../utils/historialFiltro';

const CAJERA = { id: 2, username: 'cajera', name: 'Cajera', role: 'seller' };
const CAJERA_UPPER = { id: 2, username: 'cajera', name: 'CAJERA', role: 'seller' };
const ADMIN = { id: 1, username: 'admin', name: 'Administrador', role: 'admin' };
const LEO = { id: 16, username: 'leo', name: 'LEONOR', role: 'seller' };

describe('normalizarNombreUsuario', () => {
    it('pasa a mayúsculas y recorta espacios', () => {
        expect(normalizarNombreUsuario('  Cajera ')).toBe('CAJERA');
        expect(normalizarNombreUsuario('maría lópez')).toBe('MARÍA LÓPEZ');
    });

    it('tolera vacío', () => {
        expect(normalizarNombreUsuario('')).toBe('');
        expect(normalizarNombreUsuario(null)).toBe('');
    });
});

describe('perteneceAlUsuarioHistorial / ventas', () => {
    it('admin ve todo sin mirar nombre ni id', () => {
        expect(ventaVisibleParaUsuario(ADMIN, { sellerName: 'BELEN', sellerId: 5 })).toBe(true);
        expect(perteneceAlUsuarioHistorial(ADMIN, { name: 'X', id: 99 })).toBe(true);
    });

    it('cajera con nombre Cajera ve ventas CAJERA (case-insensitive)', () => {
        expect(ventaVisibleParaUsuario(CAJERA, { sellerName: 'CAJERA', sellerId: 2 })).toBe(true);
        expect(ventaVisibleParaUsuario(CAJERA, { sellerName: 'Cajera', sellerId: 2 })).toBe(true);
        expect(ventaVisibleParaUsuario(CAJERA, { sellerName: 'cajera', sellerId: 99 })).toBe(true);
    });

    it('cajera con nombre CAJERA también ve las viejas firmadas Cajera', () => {
        expect(ventaVisibleParaUsuario(CAJERA_UPPER, { sellerName: 'Cajera', sellerId: 2 })).toBe(true);
    });

    it('coincide por sellerId aunque el nombre ya no exista', () => {
        expect(ventaVisibleParaUsuario(CAJERA, { sellerName: 'OTRO', sellerId: 2 })).toBe(true);
        expect(ventaVisibleParaUsuario(CAJERA, { sellerName: 'OTRO', sellerId: '2' })).toBe(true);
    });

    it('no muestra ventas de otra compañera ni de tienda virtual', () => {
        expect(ventaVisibleParaUsuario(CAJERA, { sellerName: 'BELEN', sellerId: 5 })).toBe(false);
        expect(ventaVisibleParaUsuario(CAJERA, { sellerName: 'Tienda virtual', sellerId: null })).toBe(false);
        expect(ventaVisibleParaUsuario(LEO, { sellerName: 'CAJERA', sellerId: 2 })).toBe(false);
    });

    it('LEONOR solo ve las suyas', () => {
        expect(ventaVisibleParaUsuario(LEO, { sellerName: 'LEONOR', sellerId: 16 })).toBe(true);
        expect(ventaVisibleParaUsuario(LEO, { sellerName: 'leonor', sellerId: 99 })).toBe(true);
        expect(ventaVisibleParaUsuario(LEO, { sellerName: 'CAJERA', sellerId: 2 })).toBe(false);
    });

    it('sin usuario no muestra nada', () => {
        expect(ventaVisibleParaUsuario(null, { sellerName: 'CAJERA', sellerId: 2 })).toBe(false);
    });
});

describe('abonos (registeredBy / userId)', () => {
    it('mismo criterio case-insensitive + id', () => {
        expect(abonoVisibleParaUsuario(CAJERA, { registeredBy: 'CAJERA', userId: 2 })).toBe(true);
        expect(abonoVisibleParaUsuario(CAJERA, { registeredBy: 'Cajera', userId: 99 })).toBe(true);
        expect(abonoVisibleParaUsuario(CAJERA, { registeredBy: 'OTRA', userId: 2 })).toBe(true);
        expect(abonoVisibleParaUsuario(CAJERA, { registeredBy: 'BELEN', userId: 5 })).toBe(false);
        expect(abonoVisibleParaUsuario(ADMIN, { registeredBy: 'BELEN', userId: 5 })).toBe(true);
    });
});
