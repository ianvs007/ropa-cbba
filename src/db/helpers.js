import { db } from './schema';
import { filterClosureMovements } from '../utils/closureMovements';
import { desglosePago } from '../utils/cobro';
import { findPendingClosureDates, planMassRegularization } from '../utils/pendingClosures';
import { agruparDuplicadosProductos, planificarReasignacionDuplicados } from '../utils/duplicateShortCodes';
import { planificarAlineacionEtiquetas } from '../utils/alinearCodigosEtiqueta';
import { CLAVES_SYNC_V2, INTERVALO_AUTO_DEFAULT_MIN, PAGO_VENTA_EN_LINEA } from '../utils/syncV2';
import { planificarIngresoSucursal } from '../utils/branchTransferIn';
import { forcePushBrowserToDisk, notifyDiskWipe, runWithDiskSyncPaused } from './diskSync';
import {
    TABLAS_BACKUP,
    TABLAS_CAJA,
    armarBackup,
    armarBackupSinSecretos,
    planificarImportacion,
    debeReemplazarUsuarios,
} from '../utils/backupDatos';

// ==============================================================================
// 🔧 HELPERS — Funciones utilitarias de base de datos
// ==============================================================================

/** 
 * Retorna la fecha actual en formato ISO manteniendo la hora LOCAL.
 * Evita que ventas nocturnas (ej: 9 PM) se registren como el día siguiente en UTC.
 */
export function getLocalISOString() {
    const now = new Date();
    const offset = now.getTimezoneOffset() * 60000; // offset en ms
    const localISOTime = (new Date(now.getTime() - offset)).toISOString();
    return localISOTime;
}

/** Genera un código de barras EAN-13 único de 13 dígitos */
let _barcodeCounter = 0;
export function generateBarcode() {
    const prefix = '200';
    const ts = Date.now().toString().slice(-7);
    // Contador cíclico para evitar colisiones en llamadas en el mismo milisegundo
    _barcodeCounter = (_barcodeCounter + 1) % 100;
    const suffix = _barcodeCounter.toString().padStart(2, '0');
    const rawCode = prefix + ts + suffix; // 3 + 7 + 2 = 12 dígitos

    let sum = 0;
    for (let i = 0; i < 12; i++) {
        sum += parseInt(rawCode[i], 10) * (i % 2 === 0 ? 1 : 3);
    }
    const checkDigit = (10 - (sum % 10)) % 10;
    return rawCode + checkDigit;
}

/** Verifica si un código de barras o código corto ya existe en la BD */
export async function barcodeExists(barcode) {
    const p = await db.products.where('barcode').equals(barcode).or('shortCode').equals(barcode).first();
    if (p) return true;
    const u = await db.barcodes.where('barcode').equals(barcode).or('shortCode').equals(barcode).first();
    return !!u;
}

/** Busca un producto por cualquier código asignado (modelo o unidad individual) */
export async function findProductByBarcode(code) {
    const p = await db.products.where('barcode').equals(code).first();
    if (p) return p;
    const unit = await db.barcodes.where('barcode').equals(code).or('shortCode').equals(code).first();
    if (unit) return await db.products.get(unit.productId);
    const short = await db.products.where('shortCode').equals(code).first();
    if (short) return short;
    return null;
}

/** Genera un código de barras único garantizado.
 *  @param {Set} [localExclusions] — set de barcodes ya generados en la misma sesión (para evitar duplicados en loops rápidos)
 */
export async function generateUniqueBarcode(localExclusions) {
    let code;
    let exists = true;
    while (exists) {
        code = generateBarcode();
        exists = (localExclusions && localExclusions.has(code)) || await barcodeExists(code);
    }
    if (localExclusions) localExclusions.add(code);
    return code;
}

/**
 * Genera un código corto único de 5 dígitos (00001 - 99999)
 * Verifica tanto en productos como en unidades individuales.
 */
export async function generateShortCode() {
    const [allProducts, allUnitBarcodes] = await Promise.all([
        db.products.where('shortCode').above('').toArray(),
        db.barcodes.where('shortCode').above('').toArray()
    ]);

    const productCodes = allProducts.map(p => parseInt(p.shortCode, 10));
    const unitCodes = allUnitBarcodes.map(b => parseInt(b.shortCode, 10));
    
    const validCodes = [...productCodes, ...unitCodes]
        .filter(n => !isNaN(n) && n > 0 && n <= 99999);

    if (validCodes.length === 0) {
        return { shortCode: '00001', globalId: crypto.randomUUID() };
    }

    const maxCode = Math.max(...validCodes);
    const newCode = maxCode + 1;
    if (newCode > 99999) throw new Error('Se ha alcanzado el límite de 99,999 códigos cortos');

    return {
        shortCode: newCode.toString().padStart(5, '0'),
        globalId: crypto.randomUUID(),
    };
}

/** Verifica si un código corto ya existe en productos o unidades */
export async function shortCodeExists(shortCode) {
    const p = await db.products.where('shortCode').equals(shortCode).first();
    if (p) return true;
    const u = await db.barcodes.where('shortCode').equals(shortCode).first();
    return !!u;
}

/**
 * Detecta shortCodes duplicados dentro de la tabla products (bug de las dos
 * pestañas: el código se pre-genera al abrir el formulario y ambas lo guardan).
 * Incluye productos archivados: un duplicado archivado puede reactivarse.
 *
 * La agrupación es lógica pura (utils/duplicateShortCodes); aquí solo se lee la BD.
 *
 * @returns {Promise<Array<{ shortCode: string, products: Array<{id, name, size, color, active}> }>>}
 */
export async function findDuplicateProductShortCodes() {
    const products = await db.products.toArray();
    return agruparDuplicadosProductos(products);
}

/**
 * Repara los shortCodes duplicados en products: por cada grupo, CONSERVA el
 * código en el producto de menor id (el más antiguo) y reasigna códigos nuevos
 * a los demás (max+1 con padStart(5,'0'), mismo criterio de generateShortCode,
 * considerando products ∪ barcodes). Todo en UNA transacción: si algo falla a
 * mitad, Dexie hace rollback completo y nunca quedan reasignaciones parciales.
 *
 * @returns {Promise<Array<{ id, name, codigoAnterior, codigoNuevo }>>} Reasignaciones hechas
 */
export async function fixDuplicateProductShortCodes() {
    return db.transaction('rw', db.products, db.barcodes, async () => {
        const [products, barcodes] = await Promise.all([
            db.products.toArray(),
            db.barcodes.toArray(),
        ]);
        const reasignaciones = planificarReasignacionDuplicados(products, barcodes);
        for (const r of reasignaciones) {
            await db.products.update(r.id, { shortCode: r.codigoNuevo });
        }
        return reasignaciones;
    });
}

/**
 * Previsualiza la alineación etiqueta↔producto SIN tocar la BD.
 * En prendas únicas, el producto adopta el shortCode de su etiqueta impresa.
 *
 * @returns {Promise<{reasignaciones, bloqueos, resumen}>}
 */
export async function previsualizarAlineacionEtiquetas() {
    const [products, barcodes] = await Promise.all([
        db.products.toArray(),
        db.barcodes.toArray(),
    ]);
    return planificarAlineacionEtiquetas(products, barcodes);
}

/**
 * Aplica la alineación etiqueta↔producto en UNA transacción Dexie.
 * Solo cambia products.shortCode (las etiquetas físicas ya impresas no se tocan).
 *
 * @returns {Promise<{reasignaciones, bloqueos, resumen}>}
 */
export async function alinearCodigosEtiquetas() {
    return db.transaction('rw', db.products, db.barcodes, async () => {
        const [products, barcodes] = await Promise.all([
            db.products.toArray(),
            db.barcodes.toArray(),
        ]);
        const plan = planificarAlineacionEtiquetas(products, barcodes);
        const ahora = new Date().toISOString();
        for (const r of plan.reasignaciones) {
            await db.products.update(r.id, {
                shortCode: r.codigoNuevo,
                updatedAt: ahora,
            });
        }
        return plan;
    });
}

// ══════════════════ SINCRONIZACIÓN v2 POR EVENTOS ══════════════════
// Capa Dexie del protocolo descrito en docs/DISENO_SYNC_EVENTOS.md. La
// decisión vive en utils/syncV2.js (pura); acá solo se lee y se escribe.

/**
 * Asigna globalId a los productos que no lo tengan (la nube rechaza filas sin
 * él). Idempotente. Devuelve cuántos se completaron.
 */
export async function garantizarGlobalIds() {
    return db.transaction('rw', db.products, async () => {
        const sinGlobal = await db.products.filter(p => !String(p.globalId ?? '').trim()).toArray();
        const ahora = new Date().toISOString();
        for (const p of sinGlobal) {
            await db.products.update(p.id, { globalId: crypto.randomUUID(), updatedAt: ahora });
        }
        return sinGlobal.length;
    });
}

/**
 * Lee (y crea si falta) la configuración local de la sync v2.
 * @returns {Promise<{dispositivoId, nombreDispositivo, ultimoEventoAck, auto, intervaloMin, ultimaOk, ultimoError}>}
 */
export async function obtenerConfigSyncV2() {
    const leer = async (clave) => (await db.settings.get(clave))?.value;

    let dispositivoId = String((await leer(CLAVES_SYNC_V2.dispositivoId)) || '').trim();
    if (!dispositivoId) {
        dispositivoId = crypto.randomUUID();
        await db.settings.put({ key: CLAVES_SYNC_V2.dispositivoId, value: dispositivoId });
    }
    const ack = Number(await leer(CLAVES_SYNC_V2.ultimoEventoAck));
    const intervalo = Number(await leer(CLAVES_SYNC_V2.intervaloMin));
    const autoRaw = await leer(CLAVES_SYNC_V2.auto);
    return {
        dispositivoId,
        nombreDispositivo: String((await leer(CLAVES_SYNC_V2.nombreDispositivo)) || 'Central'),
        ultimoEventoAck: Number.isInteger(ack) && ack > 0 ? ack : 0,
        auto: autoRaw === true || autoRaw === 1 || String(autoRaw || '') === '1',
        intervaloMin: Number.isFinite(intervalo) && intervalo >= 1 ? intervalo : INTERVALO_AUTO_DEFAULT_MIN,
        ultimaOk: (await leer(CLAVES_SYNC_V2.ultimaOk)) || null,
        ultimoError: (await leer(CLAVES_SYNC_V2.ultimoError)) || null,
    };
}

/** ¿Cuáles de estos ids de evento ya se aplicaron en este POS? */
export async function idsEventosYaAplicados(ids = []) {
    if (!ids.length) return new Set();
    const filas = await db.webEventos.bulkGet(ids.map(Number));
    return new Set(filas.filter(Boolean).map(f => Number(f.id)));
}

/**
 * Ejecuta el plan de `planificarAplicacionEventos` en UNA transacción:
 * stock + unidades + kárdex + historial venta en línea + registro en webEventos
 * (operaciones Y huérfanos, para no reintentar eternamente) + avance de
 * `ultimoEventoAck`. Si algo falla, Dexie revierte todo y el ack no avanza.
 */
export async function aplicarPlanEventos(plan) {
    return db.transaction(
        'rw',
        [db.products, db.barcodes, db.kardex, db.webEventos, db.settings, db.sales],
        async () => {
        const ahora = new Date().toISOString();
        const fechaLocal = getLocalISOString();

        for (const op of plan.operaciones) {
            // Historial sin stock (confirmacion / entrega).
            if (op.soloHistorial && op.historial) {
                await aplicarHistorialVentaEnLinea(op, fechaLocal);
                await db.webEventos.put({
                    id: op.eventoId,
                    tipo: op.tipo,
                    productId: op.productId,
                    pedidoRef: op.pedidoRef,
                    delta: 0,
                    resultado: op.aviso ? 'aplicado_con_aviso' : 'aplicado',
                    aviso: op.aviso || null,
                    aplicadoEn: ahora,
                });
                continue;
            }

            if (op.productId != null && op.stockNuevo != null) {
                await db.products.update(op.productId, { stock: op.stockNuevo, updatedAt: ahora });
            }
            for (const u of op.unidadesAMarcar) {
                await db.barcodes.update(u.id, { used: true, usedRef: `WEB #${op.pedidoRef}` });
            }
            for (const u of op.unidadesALiberar) {
                await db.barcodes.update(u.id, { used: false, usedRef: '' });
            }
            if (op.kardex?.qty > 0 && op.productId != null) {
                await db.kardex.add({
                    productId: op.productId,
                    date: fechaLocal,
                    type: op.kardex.type,
                    qty: op.kardex.qty,
                    notes: op.kardex.notes,
                    balanceAfter: op.stockNuevo,
                    unitCodes: (op.kardex.type === 'salida' ? op.unidadesAMarcar : op.unidadesALiberar)
                        .map(u => ({ shortCode: u.shortCode || '', barcode: u.barcode || '' })),
                });
            }
            // Cancelación/expiración: si ya había venta en historial, anularla.
            if (op.historial?.accion === 'cancelar' && op.pedidoRef) {
                const venta = await db.sales.where('pedidoRefWeb').equals(op.pedidoRef).first();
                if (venta && venta.status !== 'annulled') {
                    await db.sales.update(venta.id, {
                        status: 'annulled',
                        deliveryStatus: 'cancelado',
                    });
                }
            }
            await db.webEventos.put({
                id: op.eventoId,
                tipo: op.tipo,
                productId: op.productId,
                pedidoRef: op.pedidoRef,
                delta: op.delta,
                resultado: op.aviso ? 'aplicado_con_aviso' : 'aplicado',
                aviso: op.aviso || null,
                aplicadoEn: ahora,
            });
        }
        for (const h of plan.huerfanos) {
            await db.webEventos.put({
                id: h.eventoId,
                tipo: h.tipo,
                productId: null,
                pedidoRef: '',
                delta: 0,
                resultado: 'huerfano',
                aviso: h.motivo,
                aplicadoEn: ahora,
            });
        }

        if (plan.ultimoId > 0) {
            const actual = Number((await db.settings.get(CLAVES_SYNC_V2.ultimoEventoAck))?.value) || 0;
            if (plan.ultimoId > actual) {
                await db.settings.put({ key: CLAVES_SYNC_V2.ultimoEventoAck, value: String(plan.ultimoId) });
            }
        }
        return plan.resumen;
    });
}

/**
 * Alta / entrega de venta web en historial. No toca caja (paymentMethod en_linea,
 * sellerId null). Agrupa ítems del mismo pedidoRefWeb en una sola venta.
 */
async function aplicarHistorialVentaEnLinea(op, fechaLocal) {
    const ref = op.pedidoRef;
    if (!ref) return;
    const h = op.historial;
    let venta = await db.sales.where('pedidoRefWeb').equals(ref).first();

    if (h.accion === 'entregar') {
        if (venta) {
            await db.sales.update(venta.id, { deliveryStatus: 'entregado' });
        }
        return;
    }

    // alta (confirmacion)
    const item = h.item;
    if (!item) return;
    if (venta) {
        const items = [...(venta.items || [])];
        const ya = items.some((it) => it.eventoId === item.eventoId);
        if (!ya) {
            items.push(item);
            const total = items.reduce((s, it) => s + (Number(it.price) || 0) * (Number(it.qty) || 0), 0);
            await db.sales.update(venta.id, {
                items,
                total,
                deliveryStatus: venta.deliveryStatus || 'pendiente_entrega',
                status: venta.status === 'annulled' ? 'annulled' : 'active',
            });
        }
        return;
    }

    const fecha = h.creadoEn
        ? (String(h.creadoEn).includes('T') ? h.creadoEn : String(h.creadoEn).replace(' ', 'T') + 'Z')
        : fechaLocal;
    await db.sales.add({
        date: fecha,
        items: [item],
        total: (Number(item.price) || 0) * (Number(item.qty) || 0),
        paymentMethod: PAGO_VENTA_EN_LINEA,
        received: 0,
        change: 0,
        sellerId: null,
        sellerName: 'Tienda virtual',
        status: 'active',
        channel: 'venta_en_linea',
        pedidoRefWeb: ref,
        deliveryStatus: h.deliveryStatus || 'pendiente_entrega',
        excludeFromCash: true,
    });
}

/**
 * Sanea los códigos cortos de todas las unidades de barcode que no tengan uno asignado.
 * Retorna la cantidad de registros actualizados.
 */
export async function fixMissingShortCodes() {
    const allProducts = await db.products.toArray();
    const allUnitBarcodes = await db.barcodes.toArray();
    
    // Primero, detectar duplicados
    const codeFrequency = new Map();
    for (const unitBarcode of allUnitBarcodes) {
        if (unitBarcode.shortCode) {
            const freq = codeFrequency.get(unitBarcode.shortCode) || 0;
            codeFrequency.set(unitBarcode.shortCode, freq + 1);
        }
    }
    
    // Encontrar códigos duplicados
    const duplicates = [];
    for (const [code, freq] of codeFrequency.entries()) {
        if (freq > 1) {
            duplicates.push({ code, freq });
        }
    }
    
    if (duplicates.length === 0 && allUnitBarcodes.every(b => b.shortCode)) {
        return 0;
    }
    
    const usedCodes = new Set();
    
    // Recopilar códigos usados de productos
    for (const product of allProducts) {
        const code = parseInt(product.shortCode, 10);
        if (!isNaN(code) && code > 0) {
            usedCodes.add(code);
        }
    }
    
    // Recopilar códigos usados de unidades de barcode (solo únicos)
    const barcodesByCode = new Map();
    for (const unitBarcode of allUnitBarcodes) {
        if (unitBarcode.shortCode) {
            const code = parseInt(unitBarcode.shortCode, 10);
            if (!isNaN(code) && code > 0) {
                if (!barcodesByCode.has(code)) {
                    barcodesByCode.set(code, []);
                }
                barcodesByCode.get(code).push(unitBarcode);
                usedCodes.add(code);
            }
        }
    }
    
    let counter = 1;
    let updatedCount = 0;
    
    // Filtrar unidades que necesitan código corto (sin código o duplicado)
    const barcodesToUpdate = [];
    for (const unitBarcode of allUnitBarcodes) {
        if (!unitBarcode.shortCode || isNaN(parseInt(unitBarcode.shortCode, 10))) {
            barcodesToUpdate.push(unitBarcode);
        } else {
            // Verificar si es un duplicado (más de uno con el mismo código)
            const code = parseInt(unitBarcode.shortCode, 10);
            const unitsWithSameCode = barcodesByCode.get(code) || [];
            if (unitsWithSameCode.length > 1) {
                // Mantener solo el primero, los demás necesitan nuevo código
                if (unitsWithSameCode.indexOf(unitBarcode) > 0) {
                    barcodesToUpdate.push(unitBarcode);
                }
            }
        }
    }
    
    // Asignar códigos cortos únicos
    for (const unitBarcode of barcodesToUpdate) {
        while (usedCodes.has(counter)) {
            counter++;
        }
        const newShortCode = counter.toString().padStart(5, '0');
        await db.barcodes.update(unitBarcode.id, { shortCode: newShortCode });
        usedCodes.add(counter);
        counter++;
        updatedCount++;
    }
    
    return updatedCount;
}

/**
 * Genera N códigos de barras únicos para un producto específico.
 * Ahora también asigna un código corto único por unidad.
 */
export async function generateBarcodesForProduct(productId, qty) {
    const generated = [];

    // Obtener TODOS los códigos cortos usados (productos + unidades)
    const allProducts = await db.products.toArray();
    const allUnitBarcodes = await db.barcodes.toArray();

    const usedCodes = new Set();
    
    // Recopilar códigos de productos
    for (const p of allProducts) {
        if (p.shortCode) {
            const code = parseInt(p.shortCode, 10);
            if (!isNaN(code) && code > 0) {
                usedCodes.add(code);
            }
        }
    }
    
    // Recopilar códigos de unidades existentes
    for (const b of allUnitBarcodes) {
        if (b.shortCode) {
            const code = parseInt(b.shortCode, 10);
            if (!isNaN(code) && code > 0) {
                usedCodes.add(code);
            }
        }
    }

    // Pre-generar todos los EAN únicos ANTES de abrir la transacción
    // (generateUniqueBarcode hace lecturas asíncronas que Dexie no permite dentro de tx)
    const preGenerated = [];
    const generatedEANs = new Set(); // evita duplicados dentro del mismo lote
    let counter = 1;
    for (let i = 0; i < qty; i++) {
        const barcode = await generateUniqueBarcode(generatedEANs);
        while (usedCodes.has(counter)) counter++;
        const shortCode = counter.toString().padStart(5, '0');
        usedCodes.add(counter);
        counter++;
        preGenerated.push({ barcode, shortCode });
    }

    // Insertar todos los barcodes en una sola transacción atómica
    // Si falla a mitad, Dexie hace rollback completo → nunca quedan barcodes parciales
    await db.transaction('rw', db.barcodes, async () => {
        const now = getLocalISOString();
        for (const { barcode, shortCode } of preGenerated) {
            await db.barcodes.add({
                productId,
                barcode,
                shortCode,
                used: false,
                createdAt: now,
            });
            generated.push({ barcode, shortCode });
        }
    });

    // Retorna [{barcode, shortCode}] para que los llamadores puedan registrar unitCodes en kardex
    return generated;
}

/** Descuenta stock al realizar una venta (transacción atómica) */
export async function discountStock(items) {
    return db.transaction('rw', db.products, db.kardex, db.barcodes, async () => {
        const unitCodesMap = {};
        for (const item of items) {
            const product = await db.products.get(item.productId);
            if (!product) throw new Error(`Producto ID ${item.productId} no encontrado`);
            if (product.stock < item.qty) throw new Error(`Stock insuficiente para "${product.name}"`);

            await db.products.update(item.productId, {
                stock: product.stock - item.qty,
                updatedAt: new Date().toISOString(),
            });

            const barcodesToUse = await db.barcodes
                .where('productId').equals(item.productId)
                .and(b => !b.used)
                .limit(item.qty)
                .toArray();

            for (const b of barcodesToUse) {
                await db.barcodes.update(b.id, { used: true });
            }

            const codes = barcodesToUse.map(b => ({ shortCode: b.shortCode || '', barcode: b.barcode || '' }));
            unitCodesMap[item.productId] = codes;

            await db.kardex.add({
                productId: item.productId,
                date: getLocalISOString(),
                type: 'salida',
                qty: item.qty,
                notes: 'Venta',
                balanceAfter: product.stock - item.qty,
                unitCodes: codes,
            });
        }
        return unitCodesMap;
    });
}

/**
 * Asegura que el nombre de una sucursal exista en el catálogo `db.branches`.
 * @param {string} rawName
 * @returns {Promise<string>} Nombre normalizado en mayúsculas
 */
export async function ensureBranchExists(rawName) {
    const val = String(rawName ?? '').trim().toUpperCase();
    if (!val || !db.branches) return val;
    const existing = await db.branches.where('name').equals(val).first();
    if (!existing) {
        await db.branches.add({ name: val });
    }
    return val;
}

/**
 * Registra el ingreso de 1 o más unidades traídas desde una sucursal hacia un
 * producto existente en la tienda principal.
 *
 * Contablemente:
 *  - Es una transferencia interna de mercadería (no toca Caja ni Gastos).
 *  - Conserva los códigos cortos físicos de la sucursal (`00001`..`99999`) o
 *    reactiva unidades que habían salido previamente por traslado desde aquí.
 *  - Marca cada unidad en `db.barcodes` con `isBranchTransfer: true` y `originBranch`.
 *  - Registra el movimiento en `db.kardex` con `type: 'entrada'`, `subType: 'traslado_entrada'`,
 *    `originBranch`, `userId`, `registeredBy` y el detalle de `unitCodes`.
 *  - Actualiza `products.updatedAt` para que la Tienda Virtual sincronice el nuevo stock
 *    y las etiquetas físicas en el siguiente ciclo.
 */
export async function registerBranchTransferInProduct({
    productId,
    originBranch,
    notes = '',
    rawCodes = [],
    user = null,
}) {
    const sucursal = String(originBranch ?? '').trim().toUpperCase();
    if (!sucursal) throw new Error('Debes seleccionar la sucursal de origen');
    if (!Array.isArray(rawCodes) || rawCodes.length === 0) {
        throw new Error('Debes ingresar al menos 1 código corto de unidad');
    }

    // Pre-generar EANs únicos antes de abrir la transacción Dexie
    const generatedEANs = new Set();
    const eanPool = [];
    for (let i = 0; i < rawCodes.length; i++) {
        eanPool.push(await generateUniqueBarcode(generatedEANs));
    }
    let eanIdx = 0;

    const tablas = [db.products, db.barcodes, db.kardex];
    if (db.branches) tablas.push(db.branches);

    return db.transaction('rw', tablas, async () => {
        const [products, barcodes, targetProduct] = await Promise.all([
            db.products.toArray(),
            db.barcodes.toArray(),
            db.products.get(productId),
        ]);

        if (!targetProduct) throw new Error('Producto no encontrado');

        const plan = planificarIngresoSucursal({
            modo: 'producto_existente',
            originBranch: sucursal,
            notes,
            rawCodes,
            products,
            barcodes,
            targetProduct,
            buildEAN: () => eanPool[eanIdx++] || generateBarcode(),
        });

        await ensureBranchExists(plan.originBranch);

        const nowLocal = getLocalISOString();
        const nowISO = new Date().toISOString();

        await db.products.update(productId, {
            stock: plan.stockNuevo,
            updatedAt: nowISO,
        });

        for (const u of plan.unidadesAInsertar) {
            await db.barcodes.add({
                productId,
                barcode: u.barcode,
                shortCode: u.shortCode,
                used: false,
                isBranchTransfer: true,
                originBranch: plan.originBranch,
                transferInDate: nowLocal,
                createdAt: nowLocal,
            });
        }

        for (const u of plan.unidadesAReactivar) {
            await db.barcodes.update(u.id, {
                used: false,
                transferStatus: 'retornado',
                returnDate: nowLocal,
                isBranchTransfer: true,
                originBranch: plan.originBranch,
            });
        }

        await db.kardex.add({
            productId,
            date: nowLocal,
            type: 'entrada',
            subType: 'traslado_entrada',
            originBranch: plan.originBranch,
            qty: plan.qty,
            notes: plan.kardexNotes,
            balanceAfter: plan.stockNuevo,
            unitCodes: plan.unitCodesKardex,
            userId: user?.id ?? null,
            registeredBy: user?.name || user?.username || 'Sistema',
        });

        return plan;
    });
}

async function leerTablaBackup(nombre) {
    const table = db[nombre];
    if (!table || typeof table.toArray !== 'function') return [];
    return table.toArray();
}

/**
 * Lee las tablas que viajan en el backup (las mismas del SQLite, schema v28)
 * y completa la identidad de cada producto. El vector no va dentro de la prenda.
 */
async function leerTablasBackup() {
    const tablas = {};
    await Promise.all(TABLAS_BACKUP.map(async (nombre) => {
        tablas[nombre] = await leerTablaBackup(nombre);
    }));
    tablas.products = (tablas.products || []).map(p => {
        const clean = {
            ...p,
            globalId: p.globalId || crypto.randomUUID(),
            updatedAt: p.updatedAt || p.createdAt || new Date().toISOString(),
        };
        delete clean.embedding;
        return clean;
    });
    return tablas;
}

/**
 * Exporta toda la base de datos como JSON (versión 12).
 * Incluye caja (aperturas, cierres, historial y logs), embeddings y el hash
 * de cada contraseña. Reemplazarlo por *** impediría volver a entrar.
 * El archivo también puede traer syncToken; hay que guardarlo en privado.
 */
export async function exportDatabase() {
    const tablas = await leerTablasBackup();
    return armarBackup(tablas, { exportedAt: new Date().toISOString() });
}

/**
 * Misma copia, sin hashes de contraseña ni settings secretos.
 * El archivo trae `aviso` y `omitidos`. No sirve para recuperar el login.
 * La caja y los embeddings sí viajan.
 */
export async function exportDatabaseSinSecretos() {
    const tablas = await leerTablasBackup();
    return armarBackupSinSecretos(tablas, { exportedAt: new Date().toISOString() });
}

/** Importa un backup JSON a la base de datos del navegador. */
export async function importDatabase(backupObj) {
    const [usuariosActuales, settingsActuales] = await Promise.all([
        db.users.toArray(),
        db.settings.toArray(),
    ]);
    const plan = planificarImportacion(backupObj, { usuariosActuales, settingsActuales });
    if (!plan.ok) throw new Error(plan.error);

    const reemplazarUsuarios = debeReemplazarUsuarios(plan);
    const traeProductos = Array.isArray(plan.tablas.products);
    const traeEmbeddings = Array.isArray(plan.tablas.productEmbeddings);

    const tablas = [
        db.products, db.kardex, db.sales,
        db.expenseCategories, db.expenses, db.settings,
        db.reservations, db.reservationPayments, db.categories,
        db.productNames, db.productFields, db.barcodes,
        db.brands, db.colors, db.webEventos,
    ];
    if (db.productEmbeddings) tablas.push(db.productEmbeddings);
    if (db.branches) tablas.push(db.branches);
    if (db.branchTransfers) tablas.push(db.branchTransfers);
    if (reemplazarUsuarios && db.users) tablas.push(db.users);
    for (const nombre of TABLAS_CAJA) {
        if (Array.isArray(plan.tablas[nombre]) && db[nombre]) tablas.push(db[nombre]);
    }

    await runWithDiskSyncPaused(async () => {
        await db.transaction('rw',
            tablas,
            async () => {
                const extractedEmbeddings = [];
                if (traeProductos) {
                    await db.products.clear();

                    let maxShort = 0;
                    const usedShortCodes = new Set();
                    for (const p of plan.tablas.products) {
                        const n = parseInt(p.shortCode, 10);
                        if (!isNaN(n)) {
                            usedShortCodes.add(n);
                            if (n > maxShort) maxShort = n;
                        }
                    }
                    let shortCodeCounter = maxShort + 1;

                    const preparedProducts = [];
                    for (const product of plan.tablas.products) {
                        const prodData = { ...product };
                        if (!prodData.globalId) {
                            prodData.globalId = crypto.randomUUID();
                        }
                        if (!prodData.updatedAt) {
                            prodData.updatedAt = prodData.createdAt || new Date().toISOString();
                        }
                        if (!prodData.shortCode) {
                            while (usedShortCodes.has(shortCodeCounter)) shortCodeCounter++;
                            prodData.shortCode = shortCodeCounter.toString().padStart(5, '0');
                            usedShortCodes.add(shortCodeCounter);
                            shortCodeCounter++;
                        }
                        if (Array.isArray(prodData.embedding) && prodData.embedding.length > 0 && prodData.id != null) {
                            extractedEmbeddings.push({
                                productId: prodData.id,
                                globalId: prodData.globalId || null,
                                embedding: prodData.embedding,
                            });
                            prodData.hasEmbedding = 1;
                        }
                        delete prodData.embedding;
                        preparedProducts.push(prodData);
                    }

                    for (let i = 0; i < preparedProducts.length; i += 250) {
                        await db.products.bulkPut(preparedProducts.slice(i, i + 250));
                    }
                }
                // Solo se toca la tabla de vectores si el archivo trae productos
                // (catálogo nuevo) o trae la tabla explícita. Un archivo sin
                // ninguna de las dos no borra los vectores de esta máquina.
                if (db.productEmbeddings && (traeProductos || traeEmbeddings)) {
                    await db.productEmbeddings.clear();
                    const incomingEmb = traeEmbeddings ? plan.tablas.productEmbeddings : [];
                    const mergedEmb = [...incomingEmb, ...extractedEmbeddings];
                    for (let i = 0; i < mergedEmb.length; i += 250) {
                        await db.productEmbeddings.bulkPut(mergedEmb.slice(i, i + 250));
                    }
                }
                const escribir = async (nombre, escribirFilas) => {
                    if (!Array.isArray(plan.tablas[nombre]) || !db[nombre]) return;
                    await escribirFilas(plan.tablas[nombre]);
                };
                await escribir('kardex', async (filas) => { await db.kardex.clear(); if (filas.length) await db.kardex.bulkAdd(filas); });
                await escribir('sales', async (filas) => { await db.sales.clear(); if (filas.length) await db.sales.bulkAdd(filas); });
                await escribir('expenseCategories', async (filas) => { await db.expenseCategories.clear(); if (filas.length) await db.expenseCategories.bulkAdd(filas); });
                await escribir('expenses', async (filas) => { await db.expenses.clear(); if (filas.length) await db.expenses.bulkAdd(filas); });
                await escribir('settings', async (filas) => { await db.settings.clear(); if (filas.length) await db.settings.bulkPut(filas); });
                await escribir('reservations', async (filas) => { await db.reservations.clear(); if (filas.length) await db.reservations.bulkAdd(filas); });
                await escribir('reservationPayments', async (filas) => { await db.reservationPayments.clear(); if (filas.length) await db.reservationPayments.bulkAdd(filas); });
                await escribir('categories', async (filas) => { await db.categories.clear(); if (filas.length) await db.categories.bulkAdd(filas); });
                await escribir('productNames', async (filas) => { await db.productNames.clear(); if (filas.length) await db.productNames.bulkAdd(filas); });
                await escribir('productFields', async (filas) => { await db.productFields.clear(); if (filas.length) await db.productFields.bulkAdd(filas); });
                await escribir('barcodes', async (filas) => { await db.barcodes.clear(); if (filas.length) await db.barcodes.bulkAdd(filas); });
                await escribir('brands', async (filas) => { await db.brands.clear(); if (filas.length) await db.brands.bulkAdd(filas); });
                await escribir('colors', async (filas) => { await db.colors.clear(); if (filas.length) await db.colors.bulkAdd(filas); });
                await escribir('branches', async (filas) => { await db.branches.clear(); if (filas.length) await db.branches.bulkAdd(filas); });
                await escribir('branchTransfers', async (filas) => { await db.branchTransfers.clear(); if (filas.length) await db.branchTransfers.bulkAdd(filas); });
                await escribir('webEventos', async (filas) => { await db.webEventos.clear(); if (filas.length) await db.webEventos.bulkPut(filas); });
                if (reemplazarUsuarios) {
                    await db.users.clear();
                    if (plan.tablas.users.length) await db.users.bulkAdd(plan.tablas.users);
                }
                for (const nombre of TABLAS_CAJA) {
                    if (!Array.isArray(plan.tablas[nombre]) || !db[nombre]) continue;
                    await db[nombre].clear();
                    if (plan.tablas[nombre].length) await db[nombre].bulkAdd(plan.tablas[nombre]);
                }
            }
        );
    });
    await forcePushBrowserToDisk(db).catch(() => {});
    return { avisos: plan.avisos, usuariosOmitidos: plan.usuariosOmitidos };
}

/**
 * Reinicia la BD para producción:
 * Borra transacciones pero mantiene productos, usuarios y configuración.
 */
export async function resetForProduction() {
    await runWithDiskSyncPaused(async () => {
        await db.transaction('rw',
            db.sales, db.expenses, db.kardex,
            db.reservations, db.reservationPayments,
            db.barcodes, db.products,
            db.cashClosures, db.cashClosureHistory, db.securityLogs,
            async () => {
                await Promise.all([
                    db.sales.clear(),
                    db.expenses.clear(),
                    db.kardex.clear(),
                    db.reservations.clear(),
                    db.reservationPayments.clear(),
                    db.barcodes.clear(),
                    db.cashClosures.clear(),
                    db.cashClosureHistory.clear(),
                    db.securityLogs.clear(),
                ]);
                await db.products.toCollection().modify({ stock: 0 });
            }
        );
    });
    await forcePushBrowserToDisk(db).catch(() => {});
}

/**
 * Elimina TODA la base de datos IndexedDB y en disco, y recarga la página.
 * Al recargar, Dexie re-creará la BD vacía y el seed insertará los datos iniciales.
 */
export async function deleteEntireDatabase() {
    await notifyDiskWipe();
    await db.delete();
    window.location.reload();
}


/**
 * Calcula todos los totales para un cierre de caja en una fecha específica.
 * @param {string} date - Fecha en formato YYYY-MM-DD
 */
export async function calculateClosureData(date, userId = null, shiftId = null, options = {}) {
    if (!date) return null;
    try {
        const [rawSales, rawResPayments, rawExpenses] = await Promise.all([
            db.sales.where('date').startsWith(date).toArray(),
            db.reservationPayments.where('date').startsWith(date).toArray(),
            db.expenses.where('date').startsWith(date).toArray()
        ]);

        // Filtrado por usuario/turno extraído a lógica pura (utils/closureMovements):
        // misma semántica de siempre + modo allUsers para regularización de día
        // completo en cierres RETROACTIVOS (los movimientos pendientes pueden ser
        // de un vendedor que ya no existe)
        const { sales, resPayments, expenses } = filterClosureMovements({
            sales: rawSales,
            resPayments: rawResPayments,
            expenses: rawExpenses,
            userId,
            shiftId,
            allUsers: !!options.allUsers,
        });

        // ── CORRECCIÓN: Filtrar ventas anuladas ──
        const filteredSales = (sales || []).filter(s => s.status !== 'annulled');
        
        // ── CORRECCIÓN: Filtrar gastos ──
        const filteredExp = (expenses || []).filter(e => !e.status || e.status !== 'annulled');
        
        // ── OPTIMIZACIÓN: Validar pagos de reserva sin cargar TODAS las reservas ──
        const resIds = Array.from(new Set((resPayments || []).map(p => p.reservationId)));
        const resObjects = await db.reservations.bulkGet(resIds);
        const activeResIds = new Set(resObjects.filter(r => r && r.status !== 'cancelled' && r.status !== 'annulled').map(r => r.id));

        const filteredRes = (resPayments || []).filter(p => 
            p.status !== 'annulled' && 
            activeResIds.has(p.reservationId)
        );

        // Ventas web (en_linea) no entran a caja ni al total de cierre del turno.
        const salesCaja = filteredSales.filter(
            (s) => s.paymentMethod !== 'reserva' && s.paymentMethod !== 'en_linea' && !s.excludeFromCash
        );

        const allMoneyIn = [
            ...salesCaja.map(s => ({ ...s, tipo: 'VENTA', amount: s.total || 0, method: s.paymentMethod || 'efectivo' })),
            ...filteredRes.map(p => ({ ...p, tipo: 'RESERVA', amount: p.amount || 0, method: p.paymentMethod || 'efectivo' }))
        ];

        const totalSales = allMoneyIn.reduce((s, v) => s + v.amount, 0);

        // Una venta híbrida suma su parte en efectivo al cajón y su parte QR al banco.
        const ventasConMetodo = filteredSales.filter(s => s.paymentMethod);
        const cashSales = ventasConMetodo.reduce((s, v) => s + desglosePago(v).efectivo, 0);
        const cashReservations = filteredRes.filter(p => p.paymentMethod === 'efectivo').reduce((s, v) => s + (v.amount || 0), 0);
        
        const qrSales = ventasConMetodo.reduce((s, v) => s + desglosePago(v).qr, 0);
        const qrReservations = filteredRes.filter(v => v.paymentMethod === 'qr').reduce((s, v) => s + (v.amount || 0), 0);

        const totalExpenses = filteredExp.reduce((s, v) => s + (v.amount || 0), 0);
        const cashExpenses = filteredExp.filter(e => e.paymentMethod === 'efectivo').reduce((s, v) => s + (v.amount || 0), 0);

        const totalDiscounts = filteredSales.reduce((s, v) => {
            const itemDiscounts = (v.items || []).reduce((a, i) => {
                const original = i.originalPrice ?? i.price;
                const discount = original > i.price ? (original - i.price) * i.qty : 0;
                return a + discount;
            }, 0);
            return s + itemDiscounts;
        }, 0);

        const itemsSold = filteredSales.reduce((s, v) => s + (v.items || []).reduce((a, i) => a + i.qty, 0), 0);

        return {
            date,
            all: allMoneyIn,
            salesCount: filteredSales.length,
            reservationPaymentsCount: filteredRes.length,
            transactionCount: filteredSales.length + filteredRes.length,
            itemsSold,
            totalSales,
            totalExpenses,
            cashExpenses,
            cashSales,
            cashReservations,
            qrSales,
            qrReservations,
            totalCashIn: cashSales + cashReservations,
            totalQrIn: qrSales + qrReservations,
            totalDiscounts,
            netIncome: totalSales - totalExpenses,
            expensesCount: filteredExp.length
        };
    } catch (error) {
        console.error("Error calculating closure data:", error);
        // Retornar objeto vacío compatible para evitar crashes de UI
        return {
            date, all: [], salesCount: 0, reservationPaymentsCount: 0, transactionCount: 0,
            itemsSold: 0, totalSales: 0, totalExpenses: 0,
            cashExpenses: 0, cashSales: 0, cashReservations: 0, qrSales: 0, qrReservations: 0,
            totalCashIn: 0, totalQrIn: 0, totalDiscounts: 0, netIncome: 0, expensesCount: 0,
            error: true
        };
    }
}

/**
 * Sincroniza el registro de cierre de caja si ya existe para la fecha dada.
 * Útil para actualizar totales tras anular ventas o borrar gastos post-cierre.
 */
/** Sincroniza automáticamente un cierre de caja con los datos reales si ya existe */
export async function syncClosureIfDateExists(dateRaw, userId = null, shiftId = null) {
    if (!dateRaw) return;
    const date = dateRaw.split('T')[0];
    
    // Buscar el cierre de este turno específico o del día/usuario
    let existing;
    if (shiftId) {
        existing = await db.table('cashClosures')
            .where('openingId').equals(shiftId)
            .first();
    } else {
        let query = db.table('cashClosures').where('date').equals(date);
        if (userId !== null && userId !== undefined) {
            query = query.filter(c => c.userId && c.userId.toString() === userId.toString());
        } else if (userId === undefined) {
            return;
        }
        existing = await query.first();
    }
    
    if (!existing) return;

    // Validar que el cierre pertenece al usuario que solicita la sincronización
    if (userId !== null && userId !== undefined && existing.userId && existing.userId.toString() !== userId.toString()) return;

    // Cierres retroactivos se recalculan a nivel día completo (allUsers): sus
    // movimientos pueden ser de otro usuario y un recálculo por usuario los
    // dejaría en cero
    const newData = await calculateClosureData(date, userId, shiftId || existing.openingId, { allUsers: !!existing.retroactive });
    
    await db.cashClosures.update(existing.id, {
        totalSales: newData.totalSales,
        totalExpenses: newData.totalExpenses,
        cashExpenses: newData.cashExpenses,
        netIncome: newData.netIncome,
        salesCount: newData.salesCount,
        reservationPaymentsCount: newData.reservationPaymentsCount,
        transactionCount: newData.transactionCount,
        expensesCount: newData.expensesCount,
        itemsSold: newData.itemsSold,
        syncAt: new Date().toISOString()
    });

}
/**
 * Calcula el resumen completo de un mes (Ingresos, Gastos, Utilidad).
 * @param {string} monthKey - Mes en formato YYYY-MM
 */
export async function calculateMonthlySummary(monthKey) {
    const [sales, resPayments, expenses, categories, closures] = await Promise.all([
        db.sales.toArray(),
        db.reservationPayments.toArray(),
        db.expenses.toArray(),
        db.expenseCategories.toArray(),
        db.table('cashClosures').toArray()
    ]);

    // ── ROBUSTEZ: Filtrar pagos de reserva considerando el estado de la reserva padre ──
    const reservations = await db.reservations.toArray();
    const activeResIds = new Set(reservations.filter(r => r.status !== 'cancelled' && r.status !== 'annulled').map(r => r.id));

    const mSales = sales.filter(s => s.date?.startsWith(monthKey) && s.status !== 'annulled');
    const mRes = resPayments.filter(p => 
        p.date?.startsWith(monthKey) && 
        p.status !== 'annulled' && 
        activeResIds.has(p.reservationId)
    );
    const mExp = expenses.filter(e => e.date?.startsWith(monthKey) && (!e.status || e.status !== 'annulled'));
    const mClosures = closures.filter(c => c.date?.startsWith(monthKey));

    // Ingresos
    const totalSalesDirect = mSales.filter(s => s.paymentMethod !== 'reserva').reduce((s, v) => s + (v.total || 0), 0);
    const totalResPayments = mRes.reduce((s, v) => s + (v.amount || 0), 0);
    const totalIncome = totalSalesDirect + totalResPayments;

    // Gastos
    const totalExpenses = mExp.reduce((s, v) => s + (v.amount || 0), 0);
    
    // Desglose de Gastos por Categoría
    const catMap = {};
    categories.forEach(c => catMap[c.id] = c.name);
    
    const expensesByCategory = mExp.reduce((acc, e) => {
        const catName = catMap[e.categoryId] || 'Otros';
        acc[catName] = (acc[catName] || 0) + e.amount;
        return acc;
    }, {});

    // Métricas
    const itemsSold = mSales.reduce((sum, s) => sum + (s.items || []).reduce((a, i) => a + i.qty, 0), 0);

    // Costo de mercadería vendida (COGS) y utilidad bruta de productos
    // Se calcula sobre el costo almacenado en cada ítem de la venta (item.cost)
    const totalCost = mSales.reduce((sum, s) =>
        sum + (s.items || []).reduce((a, i) => a + ((i.cost || 0) * (i.qty || 0)), 0), 0);
    const productProfit = totalSalesDirect - totalCost;

    return {
        monthKey,
        totalSales: totalIncome,
        salesDirect: totalSalesDirect,
        resPayments: totalResPayments,
        totalExpenses,
        totalCost,
        productProfit,
        expensesByCategory: Object.entries(expensesByCategory).map(([name, value]) => ({ name, value })),
        netProfit: productProfit - totalExpenses,
        salesCount: mSales.length,
        resCount: mRes.length,
        itemsSold,
        closuresCount: mClosures.length,
        dailyDetails: mClosures.sort((a,b) => a.date.localeCompare(b.date))
    };
}

/**
 * 🛠️ Regulariza en lote todos los días pendientes de cierre (o el subconjunto indicado)
 * en UNA transacción atómica de Dexie, registrando la auditoría en `cashClosureHistory`
 * y sincronizando con el disco local.
 *
 * @param {Object} [options]
 * @param {string[]} [options.dates] Fechas YYYY-MM-DD a regularizar (si se omite, detecta todas las anteriores a today)
 * @param {string} [options.today] Fecha de hoy YYYY-MM-DD
 * @param {Object} [options.user] Usuario activo que ejecuta la regularización
 * @returns {Promise<{ count: number, created: number, promoted: number, dates: string[] }>}
 */
export async function regularizePendingClosures({ dates = null, today = null, user = null } = {}) {
    const safeToday = today || getLocalISOString().slice(0, 10);
    const [sales, rawPayments, reservations, expenses, closures, openings, users] = await Promise.all([
        db.sales.toArray(),
        db.reservationPayments.toArray(),
        db.reservations.toArray(),
        db.expenses.toArray(),
        db.table('cashClosures').toArray(),
        db.table('cashOpenings').toArray(),
        db.users.toArray(),
    ]);

    const activeResIds = new Set(
        reservations.filter(r => r && r.status !== 'cancelled' && r.status !== 'annulled').map(r => r.id)
    );
    const payments = rawPayments.filter(p => p.status !== 'annulled' && (activeResIds.size === 0 || activeResIds.has(p.reservationId)));

    const pendingDates = Array.isArray(dates) && dates.length > 0
        ? dates.filter(d => d && d < safeToday)
        : findPendingClosureDates({ sales, payments: rawPayments, closures, openings, today: safeToday });

    if (pendingDates.length === 0) {
        return { count: 0, created: 0, promoted: 0, dates: [] };
    }

    const nowISO = new Date().toISOString();
    const plan = planMassRegularization({
        pendingDates,
        sales,
        payments,
        expenses,
        closures,
        openings,
        users,
        activeUser: user,
        nowISO,
    });

    let created = 0;
    let promoted = 0;

    await db.transaction('rw', db.cashClosures, db.cashClosureHistory, async () => {
        for (const item of plan) {
            if (item.action === 'PROMOVER') {
                await db.cashClosures.update(item.closureId, item.update);
                await db.cashClosureHistory.add({
                    closureId: item.closureId,
                    date: item.date,
                    changedBy: item.changedBy,
                    changedAt: item.changedAt,
                    changeType: 'retroactive',
                    changes: item.update,
                    beforeValues: item.beforeValues,
                });
                promoted += 1;
            } else {
                const newId = await db.cashClosures.add(item.insert);
                await db.cashClosureHistory.add({
                    closureId: newId,
                    date: item.date,
                    changedBy: item.changedBy,
                    changedAt: item.changedAt,
                    changeType: 'retroactive',
                    changes: { created: true, ...item.insert },
                    beforeValues: {},
                });
                created += 1;
            }
        }
    });

    await forcePushBrowserToDisk(db).catch(() => {});

    return {
        count: plan.length,
        created,
        promoted,
        dates: plan.map(p => p.date),
    };
}

