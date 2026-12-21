/**
 * Cobro en efectivo: un monto vacío o menor al total no puede registrar la venta.
 * El stock solo baja si validarCobro devuelve ok (el POS corta antes de la transacción).
 */

import { describe, it, expect } from 'vitest';
import { validarCobro, montoImpresoRecibido, completarHibrido, desglosePago, totalesPorMetodo } from '../utils/cobro';

describe('validarCobro', () => {
    it('rechaza efectivo con monto vacío', () => {
        const r = validarCobro({ payment: 'efectivo', received: '', total: 25 });
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/monto recibido/i);
    });

    it('rechaza efectivo con monto 0 cuando el total es mayor', () => {
        const r = validarCobro({ payment: 'efectivo', received: 0, total: 25 });
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/no alcanza/i);
    });

    it('rechaza el string 0 y el campo en blanco con espacios', () => {
        expect(validarCobro({ payment: 'efectivo', received: '0', total: 25 }).ok).toBe(false);
        expect(validarCobro({ payment: 'efectivo', received: '   ', total: 25 }).ok).toBe(false);
        expect(validarCobro({ payment: 'efectivo', received: null, total: 25 }).ok).toBe(false);
        expect(validarCobro({ payment: 'efectivo', received: undefined, total: 25 }).ok).toBe(false);
    });

    it('rechaza un monto positivo que no cubre el total', () => {
        const r = validarCobro({ payment: 'efectivo', received: '20', total: 25 });
        expect(r.ok).toBe(false);
    });

    it('acepta el monto exacto y calcula cambio 0', () => {
        const r = validarCobro({ payment: 'efectivo', received: '25', total: 25 });
        expect(r.ok).toBe(true);
        expect(r.received).toBe(25);
        expect(r.change).toBe(0);
    });

    it('acepta un monto mayor y calcula el cambio', () => {
        const r = validarCobro({ payment: 'efectivo', received: '30', total: 25 });
        expect(r.ok).toBe(true);
        expect(r.received).toBe(30);
        expect(r.change).toBe(5);
    });

    it('compara en centavos para no fallar por flotantes', () => {
        const r = validarCobro({ payment: 'efectivo', received: '10.10', total: 10.1 });
        expect(r.ok).toBe(true);
        expect(r.change).toBe(0);
    });

    it('rechaza montos que no son un número (texto, negativos)', () => {
        expect(validarCobro({ payment: 'efectivo', received: 'abc', total: 25 }).ok).toBe(false);
        expect(validarCobro({ payment: 'efectivo', received: -5, total: 25 }).ok).toBe(false);
    });

    it('el pago QR no exige monto recibido', () => {
        const r = validarCobro({ payment: 'qr', received: '', total: 25 });
        expect(r.ok).toBe(true);
        expect(r.received).toBe(25);
        expect(r.change).toBe(0);
    });

    it('un total 0 en efectivo sigue exigiendo un monto escrito (aunque sea 0)', () => {
        expect(validarCobro({ payment: 'efectivo', received: '', total: 0 }).ok).toBe(false);
        const r = validarCobro({ payment: 'efectivo', received: '0', total: 0 });
        expect(r.ok).toBe(true);
        expect(r.change).toBe(0);
    });
});

describe('montoImpresoRecibido', () => {
    it('un recibido 0 no se reimprime como si fuera el total', () => {
        expect(montoImpresoRecibido({ paymentMethod: 'efectivo', received: 0, total: 25 })).toBe(0);
    });

    it('si la venta vieja no trae recibido, usa el total', () => {
        expect(montoImpresoRecibido({ paymentMethod: 'efectivo', total: 25 })).toBe(25);
    });

    it('conserva el recibido real', () => {
        expect(montoImpresoRecibido({ paymentMethod: 'efectivo', received: 30, total: 25 })).toBe(30);
    });
});

describe('pago híbrido (efectivo + QR)', () => {
    const cobrar = (cashAmount, qrAmount, total = 150) =>
        validarCobro({ payment: 'hibrido', received: '', total, cashAmount, qrAmount });

    it('acepta dos montos que suman el total y devuelve ambos', () => {
        expect(cobrar('100', '50')).toEqual({ ok: true, received: 150, change: 0, cashAmount: 100, qrAmount: 50 });
    });

    it('rechaza cuando la suma no llega al total o lo supera', () => {
        expect(cobrar('100', '40').error).toMatch(/faltan 10\.00/);
        expect(cobrar('100', '60').error).toMatch(/sobran 10\.00/);
    });

    it('exige las dos partes: vacías, en 0, negativas o texto no valen', () => {
        for (const [e, q] of [['', '150'], ['150', ''], ['0', '150'], ['150', '0'], ['-10', '160'], ['abc', '50'], [undefined, undefined]]) {
            expect(cobrar(e, q).ok).toBe(false);
        }
    });

    it('compara en centavos para no fallar por flotantes', () => {
        expect(cobrar('0.10', '0.20', 0.1 + 0.2).ok).toBe(true);
        expect(cobrar('33.35', '66.65', 100).ok).toBe(true);
    });

    it('los pagos simples no devuelven desglose', () => {
        expect(validarCobro({ payment: 'qr', total: 25 })).not.toHaveProperty('qrAmount');
        expect(validarCobro({ payment: 'efectivo', received: '25', total: 25 })).not.toHaveProperty('cashAmount');
    });

    it('completa el otro monto con lo que falta', () => {
        expect(completarHibrido('100', 150)).toBe('50.00');
        expect(completarHibrido('33.35', 100)).toBe('66.65');
        expect(completarHibrido('', 150)).toBe('');
        expect(completarHibrido('150', 150)).toBe('');
        expect(completarHibrido('200', 150)).toBe('');
    });
});

describe('desglosePago y totalesPorMetodo', () => {
    const hibrida = { total: 150, paymentMethod: 'hibrido', cashAmount: 100, qrAmount: 50 };

    it('separa cada venta entre cajón y banco', () => {
        expect(desglosePago(hibrida)).toEqual({ efectivo: 100, qr: 50 });
        expect(desglosePago({ total: 80, paymentMethod: 'efectivo' })).toEqual({ efectivo: 80, qr: 0 });
        expect(desglosePago({ total: 80, paymentMethod: 'qr' })).toEqual({ efectivo: 0, qr: 80 });
        expect(desglosePago({ total: 80 })).toEqual({ efectivo: 80, qr: 0 });
    });

    it('reserva y venta en línea no mueven caja', () => {
        expect(desglosePago({ total: 80, paymentMethod: 'reserva' })).toEqual({ efectivo: 0, qr: 0 });
        expect(desglosePago({ total: 80, paymentMethod: 'en_linea' })).toEqual({ efectivo: 0, qr: 0 });
    });

    it('reparte las híbridas entre efectivo y qr sin perder dinero', () => {
        expect(totalesPorMetodo([
            hibrida,
            { total: 80, paymentMethod: 'efectivo' },
            { total: 20, paymentMethod: 'qr' },
            { total: 30, paymentMethod: 'en_linea' },
        ])).toEqual({ efectivo: 180, qr: 70, en_linea: 30 });
    });
});
