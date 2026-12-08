/**
 * Cuando la BD en disco está vacía/nueva pero hay respaldos en
 * `datos-pos/backups`, no hay que sembrar en silencio: hay que avisar
 * y ofrecer restaurar el más reciente.
 */

/**
 * @param {{ initialized?: boolean, hasOperationalData?: boolean, backupsCount?: number }} opts
 * @returns {boolean}
 */
export function debeOfrecerRestaurarBackup({
    initialized = false,
    hasOperationalData = false,
    backupsCount = 0,
} = {}) {
    if (hasOperationalData) return false;
    if ((Number(backupsCount) || 0) <= 0) return false;
    // Disco nunca inicializado, o inicializado solo con seed vacío.
    return !initialized || !hasOperationalData;
}

/**
 * Elige el backup más reciente por mtime (y nombre como desempate).
 * @param {Array<{ fileName: string, mtimeMs?: number }>} files
 * @returns {{ fileName: string, mtimeMs: number } | null}
 */
export function elegirBackupMasReciente(files = []) {
    const list = (Array.isArray(files) ? files : [])
        .filter(f => f && typeof f.fileName === 'string' && f.fileName.length > 0)
        .map(f => ({
            fileName: f.fileName,
            mtimeMs: Number(f.mtimeMs) || 0,
        }));
    if (list.length === 0) return null;
    list.sort((a, b) => {
        if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
        return b.fileName.localeCompare(a.fileName);
    });
    return list[0];
}

/**
 * Mensaje corto para UI / log de arranque.
 */
export function mensajeAvisoBackupVacio({ backupsCount = 0, latestFileName = '' } = {}) {
    const n = Number(backupsCount) || 0;
    const archivo = latestFileName ? ` El más reciente es «${latestFileName}».` : '';
    return (
        `La base de datos está vacía, pero hay ${n} respaldo(s) en datos-pos/backups.` +
        archivo +
        ' No uses la tienda vacía: restaurá ese respaldo antes de vender.'
    );
}
