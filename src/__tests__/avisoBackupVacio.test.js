import { describe, it, expect } from 'vitest';
import {
    debeOfrecerRestaurarBackup,
    elegirBackupMasReciente,
    mensajeAvisoBackupVacio,
} from '../utils/avisoBackupVacio';

describe('debeOfrecerRestaurarBackup', () => {
    it('ofrece restaurar si el disco está vacío pero hay backups', () => {
        expect(debeOfrecerRestaurarBackup({
            initialized: false,
            hasOperationalData: false,
            backupsCount: 3,
        })).toBe(true);

        expect(debeOfrecerRestaurarBackup({
            initialized: true,
            hasOperationalData: false,
            backupsCount: 1,
        })).toBe(true);
    });

    it('no ofrece si ya hay datos operativos', () => {
        expect(debeOfrecerRestaurarBackup({
            initialized: true,
            hasOperationalData: true,
            backupsCount: 5,
        })).toBe(false);
    });

    it('no ofrece si no hay backups', () => {
        expect(debeOfrecerRestaurarBackup({
            initialized: false,
            hasOperationalData: false,
            backupsCount: 0,
        })).toBe(false);
    });
});

describe('elegirBackupMasReciente', () => {
    it('elige el de mayor mtime', () => {
        const elegido = elegirBackupMasReciente([
            { fileName: 'backup-auto-2026-12-01.sqlite', mtimeMs: 100 },
            { fileName: 'backup-previo-importacion-2026-12-07.sqlite', mtimeMs: 700 },
            { fileName: 'backup-auto-2026-12-06.sqlite', mtimeMs: 600 },
        ]);
        expect(elegido.fileName).toBe('backup-previo-importacion-2026-12-07.sqlite');
        expect(elegido.mtimeMs).toBe(700);
    });

    it('lista vacía → null', () => {
        expect(elegirBackupMasReciente([])).toBeNull();
        expect(elegirBackupMasReciente(null)).toBeNull();
    });
});

describe('mensajeAvisoBackupVacio', () => {
    it('incluye conteo y nombre del archivo', () => {
        const msg = mensajeAvisoBackupVacio({
            backupsCount: 2,
            latestFileName: 'backup-auto-2026-12-07.sqlite',
        });
        expect(msg).toContain('2 respaldo');
        expect(msg).toContain('backup-auto-2026-12-07.sqlite');
        expect(msg).toContain('vacía');
    });
});
