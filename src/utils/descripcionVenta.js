/**
 * Descripción libre opcional de una venta del POS.
 * Misma regla que el cliente: vacío = no se guarda (undefined).
 */

/**
 * Normaliza el texto de descripción de venta.
 * @param {unknown} valor
 * @returns {string|undefined} texto recortado, o undefined si no hay contenido
 */
export function normalizarDescripcionVenta(valor) {
    if (valor == null) return undefined;
    const texto = String(valor).trim();
    return texto ? texto : undefined;
}
