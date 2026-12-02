// jsonDB.js - Funções helper para ler/gravar arquivos JSON de forma segura e atômica
const fs = require('fs');
const path = require('path');

function cloneValue(value) {
    if (value === null || typeof value !== 'object') return value;
    try {
        return JSON.parse(JSON.stringify(value));
    } catch (_) {
        return Array.isArray(value) ? [...value] : { ...value };
    }
}

/**
 * Lê um arquivo JSON de forma segura
 * @param {string} filePath - Caminho do arquivo
 * @param {*} defaultValue - Valor padrão se arquivo não existir
 * @returns {*} Dados do JSON ou defaultValue
 */
function readJSON(filePath, defaultValue = {}) {
    try {
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        if (!fs.existsSync(filePath)) {
            const initial = cloneValue(defaultValue);
            writeJSON(filePath, initial);
            return initial;
        }

        const data = fs.readFileSync(filePath, 'utf8');
        if (!data || data.trim() === '') return cloneValue(defaultValue);
        return JSON.parse(data);
    } catch (error) {
        console.error(`Erro ao ler ${filePath}:`, error);
        // Tenta recuperar backup se o arquivo principal estiver corrompido
        const backupPath = `${filePath}.bak`;
        try {
            if (fs.existsSync(backupPath)) {
                const backupData = fs.readFileSync(backupPath, 'utf8');
                if (backupData && backupData.trim() !== '') {
                    const parsed = JSON.parse(backupData);
                    console.warn(`⚠️ Recuperado backup para ${filePath}`);
                    return parsed;
                }
            }
        } catch (_) {}
        return cloneValue(defaultValue);
    }
}

/**
 * Escreve dados em arquivo JSON de forma segura e atômica
 * @param {string} filePath - Caminho do arquivo
 * @param {*} data - Dados para escrever
 */
function writeJSON(filePath, data) {
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        const serialized = JSON.stringify(data, null, 2);
        fs.writeFileSync(tempPath, serialized, 'utf8');

        // Mantém backup do último estado válido antes de substituir
        if (fs.existsSync(filePath)) {
            try {
                fs.copyFileSync(filePath, `${filePath}.bak`);
            } catch (_) {}
        }

        fs.renameSync(tempPath, filePath);
    } catch (error) {
        console.error(`Erro ao escrever ${filePath}:`, error);
        try {
            if (fs.existsSync(tempPath)) {
                fs.unlinkSync(tempPath);
            }
        } catch (_) {}
    }
}

module.exports = { readJSON, writeJSON };
