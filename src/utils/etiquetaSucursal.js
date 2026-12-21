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

export const TAMANO_SUCURSAL_MAX = 8;
export const TAMANO_SUCURSAL_MIN = 6;

/**
 * Dibuja la sucursal al pie de la etiqueta en negrita y negro pleno (el gris
 * se imprime tramado y sale borroso). Usa la letra más grande que quepa en una
 * línea; si ni la mínima alcanza, recorta el texto a la primera línea.
 *
 * @param {import('jspdf').jsPDF} doc documento en mm
 * @param {string} texto resultado de formatearSucursalEtiqueta
 * @param {{ x: number, y: number, ancho: number, alto: number }} etiqueta
 */
export function dibujarSucursalEtiqueta(doc, texto, { x, y, ancho, alto }) {
    if (!texto) return;
    const maxAncho = ancho - 4;

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(0);

    let tamano = TAMANO_SUCURSAL_MAX;
    doc.setFontSize(tamano);
    while (tamano > TAMANO_SUCURSAL_MIN && doc.getTextWidth(texto) > maxAncho) {
        tamano -= 0.5;
        doc.setFontSize(tamano);
    }

    const [linea] = doc.splitTextToSize(texto, maxAncho);
    doc.text(linea, x + ancho / 2, y + alto - 1.8, { align: 'center' });
}
