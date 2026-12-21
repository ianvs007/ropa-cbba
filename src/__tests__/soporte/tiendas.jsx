/**
 * 🏬 Tiendas físicas para pruebas: cada una carga su PROPIA copia del código del
 * POS con su PROPIA base IndexedDB en memoria, igual que las tres instalaciones.
 * Las ventas y los traslados se hacen usando las pantallas reales.
 */
import React from 'react';
import Dexie from 'dexie';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { vi } from 'vitest';
import { TOKEN_NUBE, URL_NUBE } from './nubeReal';

/**
 * @param {string} sucursal
 * @param {Object} [opts]
 * @param {boolean} [opts.conTokenEnBuzon=true]  Hoy el buzón de traslados no lee el
 *   token guardado en /sync (ver ERROR 1 en stockSucursales.test.jsx). Para poder
 *   probar lo que viene después, las tiendas se crean con ese dato ya entregado.
 *   Con `false` se usa el código tal cual está.
 */
export async function abrirTienda(sucursal, { conTokenEnBuzon = true } = {}) {
    vi.resetModules();
    Dexie.dependencies.indexedDB = new IDBFactory();
    Dexie.dependencies.IDBKeyRange = IDBKeyRange;

    if (conTokenEnBuzon) {
        vi.doMock('../../db', async (original) => {
            const real = await original();
            return {
                ...real,
                obtenerConfigSyncV2: async () => ({
                    ...(await real.obtenerConfigSyncV2()),
                    url: URL_NUBE,
                    token: TOKEN_NUBE,
                }),
            };
        });
    } else {
        vi.doUnmock('../../db');
    }

    const dbMod = await import('../../db');
    const sync = await import('../../utils/syncV2Cliente');
    const buzon = await import('../../utils/cloudBranchClient');
    const { UserProvider } = await import('../../contexts/UserContext');
    const { default: POS } = await import('../../components/POS');
    const { default: TransferModal } = await import('../../components/TransferModal');
    const { db } = dbMod;
    await dbMod.inicializacionUsuarios;

    // Lo mismo que guarda el administrador en la pantalla /sync.
    await db.settings.bulkPut([
        { key: 'syncUrl', value: URL_NUBE },
        { key: 'syncToken', value: TOKEN_NUBE },
        { key: 'printTicket', value: 'false' },
    ]);
    await buzon.guardarSucursalLocal(sucursal);
    await dbMod.ensureBranchExists('TIENDA PRINCIPAL');

    const usuario = { id: 2, name: 'CAJERA', username: 'cajera', role: 'seller' };
    const prenda = (nombre) => db.products.filter((p) => p.name === nombre).first();
    const unidades = async (nombre) => {
        const p = await prenda(nombre);
        return p ? db.barcodes.where('productId').equals(p.id).toArray() : [];
    };

    const tienda = {
        sucursal,
        db,
        dbMod,
        buzon,
        prenda,
        unidades,

        async crearPrenda({ name, stock, size = 'M', color = 'NEGRO', price = 100, cost = 50 }) {
            const { shortCode, globalId } = await dbMod.generateShortCode();
            const id = await db.products.add({
                globalId, shortCode, name, size, color, price, cost, stock,
                barcode: await dbMod.generateUniqueBarcode(),
                category: 'Otros', brand: '', active: true,
                createdAt: dbMod.getLocalISOString(), updatedAt: new Date().toISOString(),
            });
            const etiquetas = await dbMod.generateBarcodesForProduct(id, stock);
            return { id, globalId, shortCode, etiquetas: etiquetas.map((e) => e.shortCode) };
        },
        stock: async (nombre) => (await prenda(nombre))?.stock ?? 0,
        etiquetasLibres: async (nombre) => (await unidades(nombre)).filter((u) => !u.used).length,
        inventario: async () =>
            Object.fromEntries(
                (await db.products.orderBy('name').toArray())
                    .filter((p) => p.active !== false)
                    .map((p) => [p.name, p.stock])
            ),

        /** Venta en la pantalla POS: escanea cada etiqueta y cobra por QR. */
        async vender(...etiquetas) {
            sessionStorage.setItem('ropa_user', JSON.stringify(usuario));
            const ventasAntes = await db.sales.count();
            render(<UserProvider><POS /></UserProvider>);
            try {
                for (const etiqueta of etiquetas) {
                    const buscador = document.getElementById('pos-search');
                    fireEvent.change(buscador, { target: { value: etiqueta } });
                    fireEvent.keyDown(buscador, { key: 'Enter' });
                    await waitFor(() => {
                        const aviso = document.body.textContent.match(/Este código ya fue vendido|Sin stock disponible[^.]*/);
                        if (aviso) return;
                        if (buscador.value !== '') throw new Error(`Esperando la prenda ${etiqueta}`);
                    });
                    const aviso = document.body.textContent.match(/Este código ya fue vendido|Sin stock disponible para "[^"]*"/);
                    if (aviso) throw new Error(aviso[0]);
                }
                fireEvent.click(screen.getByText(/Pago QR/));
                fireEvent.click(document.getElementById('pos-checkout'));
                await waitFor(async () => {
                    if ((await db.sales.count()) !== ventasAntes + 1) throw new Error('La venta no se registró');
                });
            } finally {
                cleanup();
            }
        },

        /** Traslado en la pantalla "Trasladar a Sucursal". Devuelve el paquete generado. */
        async trasladar(etiqueta, destino) {
            render(<TransferModal user={usuario} showToast={() => {}} onClose={() => {}} />);
            try {
                fireEvent.change(screen.getByPlaceholderText('00000'), { target: { value: etiqueta } });
                fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));
                await waitFor(() => screen.getByRole('option', { name: destino }));
                fireEvent.change(screen.getByRole('combobox'), { target: { value: destino } });
                fireEvent.change(screen.getByPlaceholderText(/REPOSICIÓN DE STOCK/), { target: { value: 'PRUEBA' } });
                fireEvent.click(screen.getByRole('button', { name: 'CONFIRMAR TRASLADO' }));
                await waitFor(() => screen.getByText('Traslado Registrado'));
            } finally {
                cleanup();
            }
            return (await db.branchTransfers.orderBy('id').last()).payload;
        },
        colaDeEnvio: () => db.branchTransfers.where('status').equals('pendiente_envio').toArray(),
        reenviarCola: () => buzon.sincronizarColaTrasladosSalientes(),
        bandeja: async () => (await buzon.consultarTrasladosEntrantesNube()).pendientes,
        recibir: (paquete) => buzon.aplicarRecepcionPaqueteLocal(paquete, { user: usuario }),
        async recibirTodo() {
            const recibidos = [];
            for (const p of await tienda.bandeja()) recibidos.push(await tienda.recibir(p));
            return recibidos;
        },

        /** El botón "Sincronizar ahora" (solo lo usa la tienda principal). */
        sincronizar: () => sync.sincronizarV2(),
    };
    return tienda;
}
