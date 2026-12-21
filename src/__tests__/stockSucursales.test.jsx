// @vitest-environment jsdom
/**
 * 🧪 STOCK ENTRE LAS 3 TIENDAS Y LA TIENDA VIRTUAL — prueba de punta a punta.
 *
 * Tres POS reales (cada uno con su base) + la tienda virtual real en memoria.
 * Ver soporte/tiendas.jsx y soporte/nubeReal.js.
 *
 * Los casos "ERROR n" documentan fallas de stock que HOY existen y siguen sin
 * arreglar. Cada uno comprueba el valor equivocado actual (`hoy`) y declara el
 * valor `correcto`; cuando se arregle el código la prueba avisará para
 * convertirla en una prueba normal. Para verlos en rojo (PowerShell):
 *   $env:STOCK_ESTRICTO='1'; npx vitest run stockSucursales
 */
import process from 'node:process';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { crearNube, DIR_NUBE, URL_NUBE } from './soporte/nubeReal';
import { abrirTienda } from './soporte/tiendas';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

const PRINCIPAL = 'TIENDA PRINCIPAL';
const S1 = 'SUCURSAL 1';
const S2 = 'SUCURSAL 2';
const ESTRICTO = process.env.STOCK_ESTRICTO === '1';

if (!DIR_NUBE) {
    console.warn('⚠️ NO se prueban traslados ni sincronización: falta el repositorio tienda-virtual junto a este (o define TIENDA_VIRTUAL_DIR).');
}
const describeConNube = describe.skipIf(!DIR_NUBE);

/** Falla conocida: `obtener` devuelve lo que ocurre de verdad. */
function errorConocido(nombre, { correcto, hoy }, obtener) {
    it(nombre, async () => {
        const obtenido = await obtener();
        if (ESTRICTO) {
            expect(obtenido).toEqual(correcto);
            return;
        }
        expect(obtenido, 'El comportamiento cambió: si ya es el correcto, convierte este caso en una prueba normal')
            .toEqual(hoy);
    });
}

let nube;
beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(window, 'open').mockImplementation(() => null);
    nube = DIR_NUBE ? await crearNube() : null;
    vi.stubGlobal('fetch', nube?.fetch ?? (async () => { throw new TypeError('Failed to fetch'); }));
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

/** Suma de una prenda en todas las tiendas: un traslado nunca debe cambiarla. */
const total = async (nombre, ...tiendas) =>
    (await Promise.all(tiendas.map((t) => t.stock(nombre)))).reduce((a, b) => a + b, 0);

describe('Venta en mostrador', () => {
    it('descuenta el stock y la etiqueta vendida solo en la tienda que vendió', async () => {
        const principal = await abrirTienda(PRINCIPAL);
        const suc1 = await abrirTienda(S1);
        const { etiquetas } = await principal.crearPrenda({ name: 'POLERA', stock: 3 });
        await suc1.crearPrenda({ name: 'POLERA', stock: 3 });

        await principal.vender(etiquetas[1]);

        expect(await principal.stock('POLERA')).toBe(2);
        expect((await principal.unidades('POLERA')).filter((u) => u.used).map((u) => u.shortCode)).toEqual([etiquetas[1]]);
        expect(await suc1.stock('POLERA')).toBe(3);
        const kardex = await principal.db.kardex.toArray();
        expect(kardex).toHaveLength(1);
        expect(kardex[0]).toMatchObject({ type: 'salida', qty: 1, balanceAfter: 2 });
    });

    it('vender dos unidades juntas descuenta dos', async () => {
        const principal = await abrirTienda(PRINCIPAL);
        const { etiquetas } = await principal.crearPrenda({ name: 'JEAN', stock: 3 });
        await principal.vender(etiquetas[0], etiquetas[1]);
        expect(await principal.stock('JEAN')).toBe(1);
        expect(await principal.etiquetasLibres('JEAN')).toBe(1);
    });

    it('no deja vender dos veces la misma etiqueta', async () => {
        const principal = await abrirTienda(PRINCIPAL);
        const { etiquetas } = await principal.crearPrenda({ name: 'JEAN', stock: 2 });
        await principal.vender(etiquetas[0]);
        await expect(principal.vender(etiquetas[0])).rejects.toThrow('ya fue vendido');
        expect(await principal.stock('JEAN')).toBe(1);
    });
});

describeConNube('Traslados entre tiendas', () => {
    let principal, suc1, suc2;
    beforeEach(async () => {
        principal = await abrirTienda(PRINCIPAL);
        suc1 = await abrirTienda(S1);
        suc2 = await abrirTienda(S2);
    });

    it('principal → sucursal 1: baja en una, sube en la otra y el total no cambia', async () => {
        const { etiquetas } = await principal.crearPrenda({ name: 'PANTALON', stock: 3 });

        await principal.trasladar(etiquetas[0], S1);
        expect(await principal.stock('PANTALON')).toBe(2);
        expect(await suc1.stock('PANTALON')).toBe(0); // en camino

        expect(await suc2.bandeja()).toEqual([]);     // no es para la sucursal 2
        await suc1.recibirTodo();

        expect(await suc1.stock('PANTALON')).toBe(1);
        expect(await suc1.etiquetasLibres('PANTALON')).toBe(1);
        expect(await total('PANTALON', principal, suc1, suc2)).toBe(3);
        expect(await suc1.bandeja()).toEqual([]);
        expect(await principal.db.sales.count()).toBe(0);
    });

    it('sucursal 1 → sucursal 2 suma a la prenda que la sucursal 2 ya tenía', async () => {
        const { etiquetas } = await suc1.crearPrenda({ name: 'BLUSA', stock: 2 });
        await suc2.crearPrenda({ name: 'BLUSA', stock: 4 });

        await suc1.trasladar(etiquetas[0], S2);
        await suc2.recibirTodo();

        expect(await suc1.stock('BLUSA')).toBe(1);
        expect(await suc2.stock('BLUSA')).toBe(5);
        expect(await suc2.db.products.filter((p) => p.name === 'BLUSA').count()).toBe(1);
    });

    it('una prenda que va y vuelve deja el stock como al principio', async () => {
        const { etiquetas } = await principal.crearPrenda({ name: 'FALDA', stock: 2 });
        await principal.trasladar(etiquetas[0], S1);
        const [{ items }] = await suc1.recibirTodo();
        await suc1.trasladar(items[0].shortCode, PRINCIPAL);
        await principal.recibirTodo();

        expect(await principal.stock('FALDA')).toBe(2);
        expect(await principal.etiquetasLibres('FALDA')).toBe(2);
        expect(await suc1.stock('FALDA')).toBe(0);
    });

    it('no se puede vender ni volver a trasladar una prenda ya trasladada', async () => {
        const { etiquetas } = await principal.crearPrenda({ name: 'SACO', stock: 2 });
        await principal.trasladar(etiquetas[0], S1);
        await expect(principal.vender(etiquetas[0])).rejects.toThrow('ya fue vendido');
        await expect(principal.trasladar(etiquetas[0], S2)).rejects.toThrow();
        expect(await principal.stock('SACO')).toBe(1);
    });

    it('el traslado usa el token guardado en /sync y llega a la nube', async () => {
        const { etiquetas } = await principal.crearPrenda({ name: 'PANTALON', stock: 2 });
        await principal.trasladar(etiquetas[0], S1);
        expect(nube.uno('SELECT COUNT(*) AS n FROM traslados_buzon').n).toBe(1);
        expect(await principal.colaDeEnvio()).toHaveLength(0);
    });

    it('sin token configurado el traslado queda en cola con el motivo', async () => {
        const { etiquetas } = await principal.crearPrenda({ name: 'PANTALON', stock: 2 });
        await principal.db.settings.delete('syncToken');
        await principal.trasladar(etiquetas[0], S1);
        const [enCola] = await principal.colaDeEnvio();
        expect(enCola.lastError).toMatch('Falta configurar el Token');
    });

    it.each([
        ['prenda nueva en la principal', 0],
        ['prenda que la principal ya tenía', 3],
    ])('un código igual al de otra prenda enviada antes no mezcla el stock: %s', async (_caso, jeansPrevios) => {
        const polera = await principal.crearPrenda({ name: 'POLERA', stock: 2 });
        const jean = await suc2.crearPrenda({ name: 'JEAN', stock: 2 });
        if (jeansPrevios) await principal.crearPrenda({ name: 'JEAN', stock: jeansPrevios });
        // Cada tienda numera sus etiquetas por su cuenta: las dos tienen la misma.
        expect(jean.etiquetas[0]).toBe(polera.etiquetas[0]);

        await principal.trasladar(polera.etiquetas[0], S1);
        await suc2.trasladar(jean.etiquetas[0], PRINCIPAL);
        const [{ items }] = await principal.recibirTodo();

        expect(await principal.inventario()).toEqual({ POLERA: 1, JEAN: jeansPrevios + 1 });
        expect(items[0].shortCode).not.toBe(polera.etiquetas[0]);
        expect(await principal.etiquetasLibres('JEAN')).toBe(jeansPrevios + 1);

        // La POLERA todavía puede volver a su lugar.
        const [enSuc1] = await suc1.recibirTodo();
        await suc1.trasladar(enSuc1.items[0].shortCode, PRINCIPAL);
        await principal.recibirTodo();
        expect(await principal.inventario()).toEqual({ POLERA: 2, JEAN: jeansPrevios + 1 });
    });

    it('sin Internet el traslado no se pierde: queda en cola y llega al reenviar', async () => {
        const { etiquetas } = await principal.crearPrenda({ name: 'CHOMPA', stock: 2 });
        nube.fallar('/api/traslados/enviar', 'sin_red');
        await principal.trasladar(etiquetas[0], S1);

        expect(await principal.stock('CHOMPA')).toBe(1);
        expect(await principal.colaDeEnvio()).toHaveLength(1);
        expect(await suc1.bandeja()).toEqual([]);

        nube.restablecerInternet();
        expect(await principal.reenviarCola()).toMatchObject({ total: 1, enviados: 1, fallidos: 0 });
        expect(await principal.colaDeEnvio()).toHaveLength(0);
        await suc1.recibirTodo();
        expect(await total('CHOMPA', principal, suc1)).toBe(2);
    });

    it('si se corta la respuesta al enviar, reenviar no duplica la prenda', async () => {
        const { etiquetas } = await principal.crearPrenda({ name: 'ABRIGO', stock: 2 });
        nube.fallar('/api/traslados/enviar', 'respuesta_perdida', 1);
        await principal.trasladar(etiquetas[0], S1);
        expect(await principal.colaDeEnvio()).toHaveLength(1);
        await principal.reenviarCola();

        expect(await suc1.bandeja()).toHaveLength(1);
        await suc1.recibirTodo();
        expect(await suc1.stock('ABRIGO')).toBe(1);
    });

    it('recibir dos veces el mismo traslado se rechaza, aunque falle la confirmación', async () => {
        const { etiquetas } = await principal.crearPrenda({ name: 'BUZO', stock: 2 });
        const paquete = await principal.trasladar(etiquetas[0], S1);
        nube.fallar('/api/traslados/confirmar', 'sin_red');

        await suc1.recibir(paquete);
        expect(await suc1.bandeja()).toEqual([]);
        await expect(suc1.recibir(paquete)).rejects.toThrow('ya fue recibido');
        expect(await suc1.stock('BUZO')).toBe(1);
    });

    it('recibir por archivo (WhatsApp) también mueve el stock una sola vez', async () => {
        const { etiquetas } = await principal.crearPrenda({ name: 'SHORT', stock: 2 });
        nube.fallar('/api/traslados', 'sin_red');
        const paquete = await principal.trasladar(etiquetas[0], S1);
        await suc1.recibir(JSON.parse(JSON.stringify(paquete)));

        nube.restablecerInternet();
        await principal.reenviarCola(); // el mismo traslado llega después por la nube
        expect(await suc1.bandeja()).toEqual([]);
        expect(await total('SHORT', principal, suc1)).toBe(2);
    });
});

describeConNube('Botón diario: tienda principal → tienda virtual', () => {
    let principal, suc1;
    beforeEach(async () => {
        principal = await abrirTienda(PRINCIPAL);
        suc1 = await abrirTienda(S1);
    });

    it('la web queda con el stock exacto de la principal, sin sumar el de la sucursal', async () => {
        await principal.crearPrenda({ name: 'POLERA', stock: 3 });
        await principal.crearPrenda({ name: 'JEAN', stock: 1 });
        await principal.crearPrenda({ name: 'AGOTADO', stock: 0 });
        await suc1.crearPrenda({ name: 'POLERA', stock: 9 });
        await suc1.crearPrenda({ name: 'SOLO EN SUCURSAL', stock: 5 });

        await principal.sincronizar();

        expect(nube.catalogo()).toEqual({ AGOTADO: 0, JEAN: 1, POLERA: 3 });
        expect(nube.catalogo()).toEqual(await principal.inventario());
    });

    it('ventas y traslados del día llegan a la web al apretar el botón, no antes', async () => {
        const { etiquetas } = await principal.crearPrenda({ name: 'POLERA', stock: 5 });
        await principal.sincronizar();
        await principal.vender(etiquetas[0]);
        await principal.trasladar(etiquetas[1], S1);
        expect(nube.stockWeb('POLERA')).toBe(5);

        await principal.sincronizar();
        expect(nube.stockWeb('POLERA')).toBe(3);

        const devuelta = await suc1.recibirTodo();
        await suc1.trasladar(devuelta[0].items[0].shortCode, PRINCIPAL);
        await principal.recibirTodo();
        await principal.sincronizar();
        expect(nube.stockWeb('POLERA')).toBe(4);
    });

    it('sincronizar dos veces seguidas no cambia nada ni duplica movimientos', async () => {
        const { etiquetas } = await principal.crearPrenda({ name: 'POLERA', stock: 3 });
        await principal.sincronizar();
        await principal.vender(etiquetas[0]);
        expect((await nube.comprar('POLERA')).status).toBe(201);
        await principal.sincronizar();

        const foto = async () => ({
            web: nube.catalogo(),
            movimientosWeb: nube.movimientosStock(),
            pos: await principal.inventario(),
            kardex: await principal.db.kardex.count(),
            etiquetas: await principal.etiquetasLibres('POLERA'),
        });
        const antes = await foto();
        expect(antes).toMatchObject({ web: { POLERA: 1 }, pos: { POLERA: 1 }, kardex: 2, etiquetas: 1 });
        await principal.sincronizar();
        expect(await foto()).toEqual(antes);
    });

    it('una venta de la web baja una sola vez en la principal; cancelarla la devuelve', async () => {
        await principal.crearPrenda({ name: 'VESTIDO', stock: 2 });
        await principal.sincronizar();
        const pedido = await nube.comprar('VESTIDO');
        expect(nube.stockWeb('VESTIDO')).toBe(1);
        await principal.sincronizar();
        expect(await principal.stock('VESTIDO')).toBe(1);
        expect(nube.stockWeb('VESTIDO')).toBe(1);

        expect((await nube.cancelarPedido(pedido.codigo)).status).toBe(200);
        await principal.sincronizar();
        expect(await principal.stock('VESTIDO')).toBe(2);
        expect(await principal.etiquetasLibres('VESTIDO')).toBe(2);
        expect(nube.stockWeb('VESTIDO')).toBe(2);
    });

    it('la web no vende más de lo que recibió', async () => {
        await principal.crearPrenda({ name: 'VESTIDO', stock: 1 });
        await principal.sincronizar();
        expect((await nube.comprar('VESTIDO', 2)).status).toBe(409);
        expect((await nube.comprar('VESTIDO')).status).toBe(201);
        expect((await nube.comprar('VESTIDO')).status).toBe(409);
        expect(nube.stockWeb('VESTIDO')).toBe(0);
    });

    it('si Internet se corta a mitad, repetir el botón deja el stock correcto', async () => {
        const { etiquetas } = await principal.crearPrenda({ name: 'POLERA', stock: 3 });
        await principal.crearPrenda({ name: 'JEAN', stock: 2 });
        await principal.sincronizar();
        await principal.vender(etiquetas[0]);

        nube.fallar('/api/sync/v2/finalizar', 'sin_red');
        await expect(principal.sincronizar()).rejects.toThrow('No se pudo contactar');
        nube.restablecerInternet();
        nube.fallar('/api/sync/v2/snapshot', 'respuesta_perdida', 1);
        await principal.sincronizar();

        expect(nube.catalogo()).toEqual({ JEAN: 2, POLERA: 2 });
    });

    it.each([
        ['con su nombre guardado', S1, /Esta tienda es "SUCURSAL 1"/],
        ['sin nombre guardado', null, /Falta indicar qué tienda es esta/],
    ])('una sucursal %s no puede sincronizar ni tocar la web', async (_caso, nombre, mensaje) => {
        await principal.crearPrenda({ name: 'POLERA', stock: 3 });
        await suc1.crearPrenda({ name: 'SOLO EN SUCURSAL', stock: 5 });
        await principal.sincronizar();
        await nube.comprar('POLERA');
        if (!nombre) await suc1.db.settings.delete('branchSync.localBranch');

        const llamadasAntes = nube.llamadas.length;
        await expect(suc1.sincronizar()).rejects.toThrow(mensaje);
        expect(nube.llamadas).toHaveLength(llamadasAntes); // ni siquiera contacta la nube
        expect(nube.catalogo()).toEqual({ POLERA: 2 });

        await principal.sincronizar(); // la venta web sigue llegando a la principal
        expect(await principal.stock('POLERA')).toBe(2);
    });

    it('una prenda archivada en la principal deja de venderse en la web', async () => {
        const { id } = await principal.crearPrenda({ name: 'VIEJA', stock: 1 });
        await principal.crearPrenda({ name: 'JEAN', stock: 2 });
        await principal.sincronizar();
        await principal.db.products.update(id, { active: false });
        await principal.sincronizar();
        expect(nube.catalogo()).toEqual({ JEAN: 2 });
    });
});

/**
 * Regla de Alain (21/12/2026): solo TIENDA PRINCIPAL sincroniza con la tienda
 * virtual. Las sucursales no; entre tiendas físicas sí hay traslados.
 */
describeConNube('Regla: solo la principal sincroniza con la web; entre tiendas hay traslados', () => {
    let tiendas;
    beforeEach(async () => {
        tiendas = {
            [PRINCIPAL]: await abrirTienda(PRINCIPAL),
            [S1]: await abrirTienda(S1),
            [S2]: await abrirTienda(S2),
        };
    });

    it.each([
        [PRINCIPAL, S1], [PRINCIPAL, S2], [S1, PRINCIPAL], [S1, S2], [S2, PRINCIPAL], [S2, S1],
    ])('traslado %s → %s: mueve el stock y no cambia nada en la web', async (origen, destino) => {
        for (const t of Object.values(tiendas)) await t.crearPrenda({ name: 'PANTALON', stock: 3 });
        await tiendas[PRINCIPAL].sincronizar();
        const web = nube.fotoWeb();
        nube.llamadas.length = 0;

        const [etiqueta] = (await tiendas[origen].unidades('PANTALON')).map((u) => u.shortCode);
        await tiendas[origen].trasladar(etiqueta, destino);
        await tiendas[destino].recibirTodo();

        const esperado = { [PRINCIPAL]: 3, [S1]: 3, [S2]: 3 };
        esperado[origen]--;
        esperado[destino]++;
        for (const [nombre, t] of Object.entries(tiendas)) {
            expect([nombre, await t.stock('PANTALON')]).toEqual([nombre, esperado[nombre]]);
        }
        expect(nube.fotoWeb()).toEqual(web);
        expect(nube.llamadas.filter((l) => !l.includes('/api/traslados/'))).toEqual([]);

        // La web cambia recién cuando la principal sincroniza, y solo con SU stock.
        await tiendas[PRINCIPAL].sincronizar();
        expect(nube.catalogo()).toEqual({ PANTALON: esperado[PRINCIPAL] });
    });

    it('la sincronización automática funciona en la principal y se bloquea en una sucursal', async () => {
        await tiendas[PRINCIPAL].crearPrenda({ name: 'POLERA', stock: 3 });
        await tiendas[S1].crearPrenda({ name: 'SOLO EN SUCURSAL', stock: 5 });
        expect(await tiendas[PRINCIPAL].correrSincronizacionAutomatica()).toBeNull();
        expect(nube.catalogo()).toEqual({ POLERA: 3 });

        nube.llamadas.length = 0;
        expect(await tiendas[S1].correrSincronizacionAutomatica()).toMatch('Esta tienda es "SUCURSAL 1"');
        expect(nube.llamadas).toEqual([]);
        expect(nube.catalogo()).toEqual({ POLERA: 3 });
    });

    it('una tienda sin nombre no lo trae escrito ni puede guardarlo vacío', async () => {
        const suc1 = tiendas[S1];
        await suc1.db.settings.delete('branchSync.localBranch');
        await suc1.enPantallaSync(async (campo) => {
            const guardar = campo.parentElement.querySelector('button');
            expect(campo.value).toBe('');
            expect(guardar.disabled).toBe(true);
            fireEvent.change(campo, { target: { value: 'sucursal 1' } });
            fireEvent.click(guardar);
            await waitFor(() => screen.getByText(/Identidad de esta tienda guardada/));
        });
        expect(await suc1.nombreGuardado()).toBe(S1);
    });

    describe('con un token propio por sucursal (alcance traslados)', () => {
        beforeEach(async () => {
            await tiendas[S1].usarToken(await nube.crearToken(S1));
            await tiendas[S2].usarToken(await nube.crearToken(S2));
        });

        it('los traslados siguen funcionando entre todas las tiendas', async () => {
            const { etiquetas } = await tiendas[S1].crearPrenda({ name: 'BLUSA', stock: 3 });
            await tiendas[S1].trasladar(etiquetas[0], S2);
            await tiendas[S1].trasladar(etiquetas[1], PRINCIPAL);
            await tiendas[S2].recibirTodo();
            await tiendas[PRINCIPAL].recibirTodo();
            for (const t of Object.values(tiendas)) expect(await t.stock('BLUSA')).toBe(1);
        });

        it('aunque la sucursal se llame TIENDA PRINCIPAL por error, la nube la rechaza', async () => {
            await tiendas[PRINCIPAL].crearPrenda({ name: 'POLERA', stock: 3 });
            await tiendas[S1].crearPrenda({ name: 'SOLO EN SUCURSAL', stock: 5 });
            await tiendas[PRINCIPAL].sincronizar();
            const web = nube.fotoWeb();
            await tiendas[S1].buzon.guardarSucursalLocal(PRINCIPAL);

            await expect(tiendas[S1].sincronizar()).rejects.toThrow('no tiene permiso');
            // Tampoco puede ver ni recibir lo que va dirigido a la principal.
            await expect(tiendas[S1].bandeja()).rejects.toThrow('solo puede consultar');
            expect(nube.fotoWeb()).toEqual(web);
        });

        it('la nube rechaza ese token en todas las rutas de sincronización', async () => {
            const token = await nube.crearToken(S1);
            const rutas = ['GET /api/sync/v2/eventos', 'POST /api/sync/v2/ack', 'POST /api/sync/v2/snapshot',
                'POST /api/sync/v2/etiquetas', 'POST /api/sync/v2/finalizar', 'POST /api/sync'];
            for (const ruta of rutas) {
                const [method, camino] = ruta.split(' ');
                const r = await nube.fetch(`${URL_NUBE}${camino}`, {
                    method,
                    headers: { Authorization: `Bearer ${token}` },
                    ...(method === 'POST' ? { body: '{}' } : {}),
                });
                expect([ruta, r.status]).toEqual([ruta, 403]);
            }
        });
    });

    errorConocido(
        'RIESGO: con el token general, una sucursal guardada como TIENDA PRINCIPAL reemplaza el catálogo web',
        { correcto: { POLERA: 3 }, hoy: { 'SOLO EN SUCURSAL': 5 } },
        async () => {
            await tiendas[PRINCIPAL].crearPrenda({ name: 'POLERA', stock: 3 });
            await tiendas[S1].crearPrenda({ name: 'SOLO EN SUCURSAL', stock: 5 });
            await tiendas[PRINCIPAL].sincronizar();
            await tiendas[S1].buzon.guardarSucursalLocal(PRINCIPAL);
            await tiendas[S1].sincronizar().catch(() => {});
            return nube.catalogo();
        }
    );
});

describeConNube('Errores de stock encontrados (sin arreglar)', () => {
    errorConocido(
        'ERROR 3: cambiar talla o color en el POS duplica el stock en la web',
        { correcto: { pos: 2, web: 2 }, hoy: { pos: 2, web: 4 } },
        async () => {
            const principal = await abrirTienda(PRINCIPAL);
            const { id } = await principal.crearPrenda({ name: 'BLUSA', stock: 2, color: 'ROJO' });
            await principal.sincronizar();
            await principal.db.products.update(id, { color: 'GUINDO' });
            await principal.sincronizar();
            await principal.sincronizar(); // repetir tampoco lo corrige
            return { pos: await principal.stock('BLUSA'), web: nube.stockWeb('BLUSA') };
        }
    );

    errorConocido(
        'ERROR 4: vendida en tienda y en la web; al cancelar el pedido web reaparece una prenda que no existe',
        { correcto: { pos: 0, web: 0 }, hoy: { pos: 1, web: 1 } },
        async () => {
            const principal = await abrirTienda(PRINCIPAL);
            const { etiquetas } = await principal.crearPrenda({ name: 'VESTIDO', stock: 1 });
            await principal.sincronizar();
            await principal.vender(etiquetas[0]);           // se vende en mostrador
            const pedido = await nube.comprar('VESTIDO');   // la web aún la muestra
            expect(pedido.status).toBe(201);
            await principal.sincronizar();
            expect(await principal.stock('VESTIDO')).toBe(0);
            await nube.cancelarPedido(pedido.codigo);       // no hay prenda: se cancela
            await principal.sincronizar();
            return { pos: await principal.stock('VESTIDO'), web: nube.stockWeb('VESTIDO') };
        }
    );

    errorConocido(
        'ERROR 5: si se corta la confirmación de una venta web, la web la descuenta dos veces',
        { correcto: { pos: 4, web: 4 }, hoy: { pos: 4, web: 3 } },
        async () => {
            const principal = await abrirTienda(PRINCIPAL);
            await principal.crearPrenda({ name: 'POLERA', stock: 5 });
            await principal.sincronizar();
            await nube.comprar('POLERA');
            nube.fallar('/api/sync/v2/ack', 'sin_red', 1);
            await principal.sincronizar();
            await principal.sincronizar(); // repetir el botón no lo corrige
            return { pos: await principal.stock('POLERA'), web: nube.stockWeb('POLERA') };
        }
    );

    errorConocido(
        'ERROR 7: una prenda reservada en la tienda se sigue vendiendo en la web',
        { correcto: { web: 0 }, hoy: { web: 1 } },
        async () => {
            const principal = await abrirTienda(PRINCIPAL);
            const { id, etiquetas } = await principal.crearPrenda({ name: 'TERNO', stock: 1 });
            await principal.db.reservations.add({
                clientName: 'CLIENTE', productId: id, productShortCode: etiquetas[0], status: 'pending',
            });
            await principal.sincronizar();
            return { web: nube.stockWeb('TERNO') };
        }
    );
});
