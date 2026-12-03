/**
 * Formatea el nombre de la sucursal local para imprimirlo en etiquetas.
 * - Si empieza con "SUCURSAL" → "S. {resto}" (ej. "SUCURSAL CENTRO" → "S. CENTRO")
 * - Si ya empieza con "S." → se deja igual (normalizando el prefijo)
 * - En cualquier otro caso → "S. {nombre}" (ej. "TIENDA PRINCIPAL" → "S. TIENDA PRINCIPAL")
 * Conserva el casing del resto tal como está guardado en settings/branches.
 *
 * @param {unknown} raw
 * @returns {string} texto listo para la etiqueta, o '' si no hay nombre
 */
export function formatearSucursalEtiqueta(raw) {
    const nombre = String(raw ?? '').trim().replace(/\s+/g, ' ');
    if (!nombre) return '';

    const yaAbreviado = nombre.match(/^s\.\s*(.*)$/i);
    if (yaAbreviado) {
        const resto = yaAbreviado[1].trim();
        return resto ? `S. ${resto}` : 'S.';
    }

    const conSucursal = nombre.match(/^sucursal\b\s*(.*)$/i);
    if (conSucursal) {
        const resto = conSucursal[1].trim();
        return resto ? `S. ${resto}` : 'S.';
    }

    return `S. ${nombre}`;
}
