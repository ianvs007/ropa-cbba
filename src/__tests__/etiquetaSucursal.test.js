import { describe, it, expect, vi } from 'vitest';
import { jsPDF } from 'jspdf';
import {
    TAMANO_SUCURSAL_MAX,
    TAMANO_SUCURSAL_MIN,
    dibujarSucursalEtiqueta,
    formatearSucursalEtiqueta,
} from '../utils/etiquetaSucursal';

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

describe('dibujarSucursalEtiqueta', () => {
    const ETIQUETA = { x: 8, y: 15, ancho: 50, alto: 30 };

    const dibujar = (texto) => {
        const doc = new jsPDF({ unit: 'mm', format: [215.9, 330.2] });
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(80);
        const text = vi.spyOn(doc, 'text');
        dibujarSucursalEtiqueta(doc, texto, ETIQUETA);
        return { doc, text };
    };

    it('usa negrita, negro pleno y el tamaño máximo con un nombre normal', () => {
        const { doc, text } = dibujar('S. TIENDA PRINCIPAL');
        expect(doc.getFont().fontStyle).toBe('bold');
        expect(doc.getTextColor()).toBe('#000000');
        expect(doc.getFontSize()).toBe(TAMANO_SUCURSAL_MAX);
        expect(text.mock.calls[0][0]).toBe('S. TIENDA PRINCIPAL');
    });

    it('achica la letra para que un nombre largo entre completo', () => {
        const nombre = 'S. AVENIDA HEROINAS ESQ. JUNIN';
        const { doc, text } = dibujar(nombre);
        expect(doc.getFontSize()).toBeLessThan(TAMANO_SUCURSAL_MAX);
        expect(doc.getFontSize()).toBeGreaterThanOrEqual(TAMANO_SUCURSAL_MIN);
        expect(text.mock.calls[0][0]).toBe(nombre);
        expect(doc.getTextWidth(nombre)).toBeLessThanOrEqual(ETIQUETA.ancho - 4);
    });

    it('un nombre larguísimo se recorta sin salirse ni bajar del mínimo', () => {
        const { doc, text } = dibujar('S. ' + 'CENTRO COMERCIAL '.repeat(8).trim());
        expect(doc.getFontSize()).toBe(TAMANO_SUCURSAL_MIN);
        expect(text).toHaveBeenCalledTimes(1);
        expect(doc.getTextWidth(text.mock.calls[0][0])).toBeLessThanOrEqual(ETIQUETA.ancho - 4);
    });

    it('el PDF generado lleva la sucursal en Helvetica-Bold y negro', () => {
        const { doc } = dibujar('S. TIENDA PRINCIPAL');
        const pdf = doc.output();
        const bloque = pdf.match(/BT\n(?:(?!ET)[\s\S])*\(S\. TIENDA PRINCIPAL\) Tj/)[0];
        const [, fuente, tamano] = bloque.match(/\/(F\d+) ([\d.]+) Tf/);
        const objeto = pdf.match(new RegExp(`/${fuente} (\\d+) 0 R`))[1];
        const definicion = pdf.match(new RegExp(`\\n${objeto} 0 obj[\\s\\S]*?endobj`))[0];
        expect(definicion).toMatch(/\/BaseFont \/Helvetica-Bold\n/);
        expect(Number(tamano)).toBe(TAMANO_SUCURSAL_MAX);
        expect(bloque).toMatch(/\n0\.? g\n/);
    });

    it('no dibuja nada si no hay sucursal', () => {
        expect(dibujar('').text).not.toHaveBeenCalled();
    });
});
