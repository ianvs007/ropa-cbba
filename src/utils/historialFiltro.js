/**
 * Filtro del Historial de Caja para no-admin.
 *
 * El bug histórico comparaba `sellerName === user.name` letra por letra:
 * la cajera de fábrica (`Cajera`) no veía ventas firmadas `CAJERA`.
 * Ahora coincide sin importar mayúsculas, o por `sellerId`/`userId`.
 */

/**
 * Normaliza el nombre de exhibición de un usuario (como espera el POS al vender).
 * No toca el username de login.
 */
export function normalizarNombreUsuario(name) {
    return String(name ?? '').trim().toUpperCase();
}

/**
 * ¿El movimiento pertenece al usuario de la sesión?
 * - Admin: siempre sí (el caller suele saltar el filtro).
 * - Por id: `sellerId`/`userId` === `user.id` (comparación en string).
 * - Por nombre: igualdad case-insensitive de `sellerName`/`registeredBy`
 *   contra `user.name || user.username`.
 *
 * @param {{ role?: string, id?: any, name?: string, username?: string } | null | undefined} user
 * @param {{ name?: string | null, id?: any }} movimiento  name = sellerName o registeredBy
 */
export function perteneceAlUsuarioHistorial(user, movimiento = {}) {
    if (!user) return false;
    if (user.role === 'admin') return true;

    const movId = movimiento.id;
    const uid = user.id;
    if (
        uid !== undefined && uid !== null &&
        movId !== undefined && movId !== null &&
        String(movId) === String(uid)
    ) {
        return true;
    }

    const etiquetaUsuario = String(user.name || user.username || '').trim().toLowerCase();
    const etiquetaMov = String(movimiento.name || '').trim().toLowerCase();
    if (etiquetaUsuario && etiquetaMov && etiquetaUsuario === etiquetaMov) {
        return true;
    }

    return false;
}

/**
 * Filtro de venta directa para no-admin (admin no debería llamar esto).
 */
export function ventaVisibleParaUsuario(user, sale) {
    if (!user) return false;
    if (user.role === 'admin') return true;
    return perteneceAlUsuarioHistorial(user, {
        name: sale?.sellerName,
        id: sale?.sellerId,
    });
}

/**
 * Filtro de abono de reserva para no-admin.
 */
export function abonoVisibleParaUsuario(user, payment) {
    if (!user) return false;
    if (user.role === 'admin') return true;
    return perteneceAlUsuarioHistorial(user, {
        name: payment?.registeredBy,
        id: payment?.userId,
    });
}
