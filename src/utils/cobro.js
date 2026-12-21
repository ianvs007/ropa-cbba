/**
 * Cobro del POS. Efectivo solo se registra si el monto recibido cubre el total.
 * Un campo vacío no cuenta como 0: hay que escribir el monto (aunque la venta sea 0).
 * QR no mueve el cajón y no exige monto.
 * Híbrido: una parte en efectivo y otra por QR; las dos deben sumar el total exacto.
 */

/** Valor de `sales.paymentMethod` para una venta pagada con efectivo + QR. */
export const PAGO_HIBRIDO = 'hibrido';

function round2(n) {
    return Math.round(n * 100) / 100;
}

function parseMonto(received) {
    if (typeof received === 'number') {
        return Number.isFinite(received) ? received : null;
    }
    if (received == null) return null;
    const texto = String(received).trim();
    if (!/^\d+(\.\d{1,2})?$/.test(texto)) return null;
    return Number(texto);
}

function validarHibrido({ cashAmount, qrAmount, totalNum }) {
    const efectivo = parseMonto(cashAmount);
    const qr = parseMonto(qrAmount);
    if (efectivo == null || qr == null) {
        return { ok: false, error: 'Ingresa el monto en efectivo y el monto por QR' };
    }
    const efeCents = Math.round(efectivo * 100);
    const qrCents = Math.round(qr * 100);
    if (efeCents <= 0 || qrCents <= 0) {
        return { ok: false, error: 'En el pago híbrido ambos montos deben ser mayores a 0' };
    }
    const difCents = Math.round(totalNum * 100) - efeCents - qrCents;
    if (difCents !== 0) {
        const dif = (Math.abs(difCents) / 100).toFixed(2);
        return {
            ok: false,
            error: `Efectivo + QR debe sumar el total: ${difCents > 0 ? 'faltan' : 'sobran'} ${dif}`,
        };
    }
    return {
        ok: true,
        received: round2(totalNum),
        change: 0,
        cashAmount: efeCents / 100,
        qrAmount: qrCents / 100,
    };
}

/**
 * Parte que falta para completar el total, como texto para el otro campo.
 * Vacío si el monto escrito no es válido o ya cubre el total.
 */
export function completarHibrido(monto, total) {
    const n = parseMonto(monto);
    if (n == null) return '';
    const resto = Math.round(Number(total) * 100) - Math.round(n * 100);
    return resto > 0 ? (resto / 100).toFixed(2) : '';
}

/**
 * `cashAmount` y `qrAmount` solo se devuelven en el pago híbrido.
 * @returns {{ ok: true, received: number, change: number, cashAmount?: number, qrAmount?: number } | { ok: false, error: string }}
 */
export function validarCobro({ payment, received, total, cashAmount, qrAmount }) {
    const totalNum = Number(total);
    if (!Number.isFinite(totalNum) || totalNum < 0) {
        return { ok: false, error: 'El total de la venta no es válido' };
    }

    if (payment === PAGO_HIBRIDO) {
        return validarHibrido({ cashAmount, qrAmount, totalNum });
    }

    if (payment !== 'efectivo') {
        return { ok: true, received: round2(totalNum), change: 0 };
    }

    const vacio = received == null || (typeof received === 'string' && received.trim() === '');
    if (vacio) {
        return { ok: false, error: 'Ingresa el monto recibido. Debe cubrir el total.' };
    }

    const receivedNum = parseMonto(received);
    if (receivedNum == null) {
        return { ok: false, error: 'El monto recibido no es un número válido' };
    }

    const recCents = Math.round(receivedNum * 100);
    const totCents = Math.round(totalNum * 100);
    if (recCents < totCents) {
        return { ok: false, error: 'El monto recibido no alcanza el total' };
    }

    return {
        ok: true,
        received: recCents / 100,
        change: (recCents - totCents) / 100,
    };
}

/**
 * Cuánto de una venta entró al cajón y cuánto al banco por QR.
 * Una venta sin método (datos antiguos) cuenta como efectivo; los métodos que
 * no mueven caja (reserva, en_linea) dan 0 en ambos.
 */
export function desglosePago(sale) {
    const total = Number(sale?.total) || 0;
    const metodo = sale?.paymentMethod || 'efectivo';
    if (metodo === PAGO_HIBRIDO) {
        return { efectivo: Number(sale.cashAmount) || 0, qr: Number(sale.qrAmount) || 0 };
    }
    return {
        efectivo: metodo === 'efectivo' ? total : 0,
        qr: metodo === 'qr' ? total : 0,
    };
}

/**
 * Suma ventas por método; las híbridas se reparten entre efectivo y qr.
 * @returns {Record<string, number>}
 */
export function totalesPorMetodo(sales) {
    const totales = {};
    const sumar = (metodo, monto) => { totales[metodo] = (totales[metodo] || 0) + monto; };
    (sales || []).forEach(s => {
        const metodo = s.paymentMethod || 'efectivo';
        if (metodo === PAGO_HIBRIDO) {
            const { efectivo, qr } = desglosePago(s);
            sumar('efectivo', efectivo);
            sumar('qr', qr);
        } else {
            sumar(metodo, Number(s.total) || 0);
        }
    });
    return totales;
}

/**
 * Al reimprimir, un recibido 0 es un dato real. Solo se usa el total
 * cuando la venta vieja no trae el campo.
 */
export function montoImpresoRecibido(sale) {
    if (!sale) return 0;
    if (sale.received === 0 || (sale.received != null && sale.received !== '')) {
        const n = Number(sale.received);
        if (Number.isFinite(n)) return n;
    }
    return Number(sale.total) || 0;
}
