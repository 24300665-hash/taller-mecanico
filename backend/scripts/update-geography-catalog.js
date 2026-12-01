const fs = require('node:fs/promises');
const path = require('node:path');

const API_BASE = 'https://gaia.inegi.org.mx/wscatgeo/v2';
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const CATALOG_PATH = path.join(PROJECT_ROOT, 'frontend/inegi-state-municipality.json');

async function fetchJson(endpoint) {
  const response = await fetch(`${API_BASE}${endpoint}`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`INEGI respondió HTTP ${response.status} en ${endpoint}.`);
  return response.json();
}

async function main() {
  const stateResponse = await fetchJson('/mgee/');
  const states = (stateResponse.datos || []).map(state => ({
    code: String(state.cve_ent).padStart(2, '0'),
    name: String(state.nomgeo || '').trim(),
  })).sort((a, b) => a.code.localeCompare(b.code));

  if (states.length !== 32 || states.some(state => !/^\d{2}$/.test(state.code) || !state.name))
    throw new Error('El servicio no devolvió las 32 entidades con claves y nombres válidos.');
  if (new Set(states.map(state => state.code)).size !== 32 || new Set(states.map(state => state.name)).size !== 32)
    throw new Error('El servicio devolvió entidades duplicadas.');

  const municipalityBatches = [];
  for (let index = 0; index < states.length; index += 4) {
    const batch = states.slice(index, index + 4);
    municipalityBatches.push(...await Promise.all(batch.map(async state => {
      const response = await fetchJson(`/mgem/${state.code}`);
      return (response.datos || []).map(municipality => ({
        stateCode: state.code,
        code: String(municipality.cve_mun).padStart(3, '0'),
        name: String(municipality.nomgeo || '').trim(),
      }));
    })));
  }

  const municipalities = municipalityBatches.flat()
    .sort((a, b) => a.stateCode.localeCompare(b.stateCode) || a.code.localeCompare(b.code));
  const stateCodes = new Set(states.map(state => state.code));
  const municipalityKeys = new Set();
  for (const municipality of municipalities) {
    const key = `${municipality.stateCode}${municipality.code}`;
    if (!stateCodes.has(municipality.stateCode) || !/^\d{3}$/.test(municipality.code) || !municipality.name || municipalityKeys.has(key))
      throw new Error('El servicio devolvió municipios vacíos, duplicados o con claves inválidas.');
    municipalityKeys.add(key);
  }
  if (!municipalities.length || states.some(state => !municipalities.some(item => item.stateCode === state.code)))
    throw new Error('Faltan municipios para una o más entidades.');

  const catalog = {
    source: 'INEGI Catálogo Único de Claves Geoestadísticas, servicio web v2',
    retrievedOn: new Date().toISOString().slice(0, 10),
    states,
    municipalities,
  };
  const temporaryPath = `${CATALOG_PATH}.tmp`;
  await fs.writeFile(temporaryPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
  await fs.rename(temporaryPath, CATALOG_PATH);
  console.log(`Catálogo actualizado: ${states.length} entidades y ${municipalities.length} municipios (${catalog.retrievedOn}).`);
}

main().catch(error => {
  console.error(`No se actualizó el catálogo; se conserva la copia actual. ${error.message}`);
  process.exitCode = 1;
});
