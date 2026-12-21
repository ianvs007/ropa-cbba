/**
 * ☁️ Tienda virtual REAL para pruebas: ejecuta los handlers del repositorio
 * `tienda-virtual` sobre un SQLite en memoria creado con sus migraciones.
 * No usa Internet ni toca la base de producción.
 *
 * Dónde se busca el repositorio (el primero que exista):
 *   1. variable de entorno TIENDA_VIRTUAL_DIR
 *   2. ../tienda-virtual
 *   3. ../tienda virtual - compra de ropa
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const RAIZ_POS = path.resolve(import.meta.dirname, '../../..');

export const DIR_NUBE =
    [
        process.env.TIENDA_VIRTUAL_DIR,
        path.resolve(RAIZ_POS, '../tienda-virtual'),
        path.resolve(RAIZ_POS, '../tienda virtual - compra de ropa'),
    ].find((d) => d && existsSync(path.join(d, 'functions/lib/syncV2.js'))) || null;

export const URL_NUBE = 'https://tienda.prueba';
export const TOKEN_NUBE = 'token-de-prueba';

const RUTAS = {
    'POST /api/sync': 'api/sync.js',
    'GET /api/sync/v2/eventos': 'api/sync/v2/eventos.js',
    'POST /api/sync/v2/ack': 'api/sync/v2/ack.js',
    'POST /api/sync/v2/snapshot': 'api/sync/v2/snapshot.js',
    'POST /api/sync/v2/etiquetas': 'api/sync/v2/etiquetas.js',
    'POST /api/sync/v2/finalizar': 'api/sync/v2/finalizar.js',
    'POST /api/traslados/enviar': 'api/traslados/enviar.js',
    'GET /api/traslados/pendientes': 'api/traslados/pendientes.js',
    'POST /api/traslados/confirmar': 'api/traslados/confirmar.js',
    'POST /api/pedidos': 'api/pedidos.js',
};

const importarHandler = (rel) =>
    import(/* @vite-ignore */ path.join(DIR_NUBE, 'functions', rel).replaceAll('\\', '/'));

/** Adaptador D1 sobre node:sqlite: batch transaccional y máximo 100 parámetros, como D1. */
function crearD1() {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    const dirMigraciones = path.join(DIR_NUBE, 'migrations');
    for (const f of readdirSync(dirMigraciones).filter((n) => n.endsWith('.sql')).sort()) {
        sqlite.exec(readFileSync(path.join(dirMigraciones, f), 'utf8'));
    }

    const ejecutar = (sql, args) => {
        if (args.length > 100) throw new Error('D1: too many SQL variables');
        const st = sqlite.prepare(sql);
        if (/^\s*(SELECT|WITH)\b/i.test(sql)) return { results: st.all(...args), meta: { changes: 0 } };
        const r = st.run(...args);
        return { results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    };
    const sentencia = (sql, args = []) => ({
        sql,
        args,
        bind: (...nuevos) => sentencia(sql, nuevos),
        first: async () => ejecutar(sql, args).results[0] ?? null,
        all: async () => ejecutar(sql, args),
        run: async () => ejecutar(sql, args),
    });
    return {
        sqlite,
        DB: {
            prepare: (sql) => sentencia(sql),
            async batch(lista) {
                sqlite.exec('BEGIN');
                try {
                    const salida = lista.map((s) => ejecutar(s.sql, s.args));
                    sqlite.exec('COMMIT');
                    return salida;
                } catch (e) {
                    sqlite.exec('ROLLBACK');
                    throw e;
                }
            },
        },
    };
}

/**
 * Crea la nube y el `fetch` que la conecta con las tiendas.
 *
 * `nube.fallar(ruta, modo, veces)` programa cortes de Internet:
 *   'sin_red'          la petición no llega a la nube
 *   'respuesta_perdida' la nube SÍ la procesa, pero la tienda no recibe la respuesta
 */
export async function crearNube() {
    const { sqlite, DB } = crearD1();
    const env = { DB };
    const guardarAjuste = sqlite.prepare(
        'INSERT INTO settings (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor'
    );
    guardarAjuste.run('sync_token', TOKEN_NUBE);

    const handlers = {};
    for (const [clave, rel] of Object.entries(RUTAS)) {
        const mod = await importarHandler(rel);
        handlers[clave] = clave.startsWith('GET') ? mod.onRequestGet : mod.onRequestPost;
    }
    const pedidoAdmin = await importarHandler('api/admin/pedidos/[codigo].js');

    const tokensAdmin = await importarHandler('api/admin/api-tokens.js');

    const fallas = [];
    const llamadas = [];

    const fetchNube = async (url, init = {}) => {
        const texto = String(url);
        // El guardado en disco local del POS (/__local_db) no existe en las pruebas.
        if (!texto.startsWith(URL_NUBE)) throw new TypeError('Failed to fetch');
        const u = new URL(texto);
        const clave = `${init.method || 'GET'} ${u.pathname}`;
        llamadas.push(clave);

        const falla = fallas.find((f) => f.veces > 0 && u.pathname.startsWith(f.ruta));
        if (falla) falla.veces--;
        if (falla?.modo === 'sin_red') throw new TypeError('Failed to fetch');

        const handler = handlers[clave];
        if (!handler) return new Response('{"error":"No encontrado"}', { status: 404 });
        const respuesta = await handler({ env, request: new Request(texto, init), params: {} });
        if (falla?.modo === 'respuesta_perdida') throw new TypeError('Failed to fetch');
        return respuesta;
    };

    const uno = (sql, ...args) => sqlite.prepare(sql).get(...args);
    const todos = (sql, ...args) => sqlite.prepare(sql).all(...args);

    return {
        fetch: fetchNube,
        llamadas,
        uno,
        todos,
        fallar: (ruta, modo = 'sin_red', veces = Infinity) => fallas.push({ ruta, modo, veces }),
        restablecerInternet: () => fallas.splice(0),

        /** Unidades que un cliente puede comprar hoy en la web (solo catálogo activo). */
        stockWeb: (nombre) =>
            uno(
                `SELECT COALESCE(SUM(v.stock), 0) AS n FROM products p
                   JOIN product_variants v ON v.product_id = p.id
                  WHERE p.nombre = ? AND p.activo = 1`,
                nombre
            ).n,
        catalogo: () =>
            Object.fromEntries(
                todos(
                    `SELECT p.nombre, SUM(v.stock) AS stock FROM products p
                       JOIN product_variants v ON v.product_id = p.id
                      WHERE p.activo = 1 GROUP BY p.id ORDER BY p.nombre`
                ).map((f) => [f.nombre, f.stock])
            ),
        movimientosStock: () => uno('SELECT COUNT(*) AS n FROM stock_log').n,

        /** Compra de un cliente en la web, por el endpoint real de pedidos. */
        async comprar(nombre, cantidad = 1) {
            const v = uno(
                `SELECT p.id AS productId, v.id AS variantId FROM products p
                   JOIN product_variants v ON v.product_id = p.id
                  WHERE p.nombre = ? AND p.activo = 1 ORDER BY v.stock DESC`,
                nombre
            );
            const r = await handlers['POST /api/pedidos']({
                env,
                request: new Request(`${URL_NUBE}/api/pedidos`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1' },
                    body: JSON.stringify({
                        nombre: 'Cliente de prueba',
                        whatsapp: '70000000',
                        tipo_entrega: 'recojo',
                        items: [{ productId: v?.productId, variantId: v?.variantId, cantidad }],
                    }),
                }),
            });
            return { status: r.status, ...(await r.json()) };
        },
        /** Token propio de una tienda, creado como en el admin web → Ajustes. */
        async crearToken(sucursal, alcance = ['traslados']) {
            const r = await tokensAdmin.onRequestPost({
                env,
                request: new Request(`${URL_NUBE}/api/admin/api-tokens`, {
                    method: 'POST',
                    body: JSON.stringify({ nombre: sucursal, sucursal, alcance }),
                }),
            });
            return (await r.json()).token;
        },
        /** Todo lo que define el catálogo y el stock web, para comprobar que no cambió. */
        fotoWeb: () =>
            Object.fromEntries(
                ['products', 'product_variants', 'product_etiquetas', 'stock_log', 'stock_eventos', 'sync_dispositivos'].map(
                    (t) => [t, todos(`SELECT * FROM ${t}`)]
                )
            ),
        async cancelarPedido(codigo) {
            const r = await pedidoAdmin.onRequestPut({
                env,
                params: { codigo },
                request: new Request(`${URL_NUBE}/api/admin/pedidos/${codigo}`, {
                    method: 'PUT',
                    body: JSON.stringify({ estado: 'cancelado' }),
                }),
            });
            return { status: r.status, ...(await r.json()) };
        },
    };
}
