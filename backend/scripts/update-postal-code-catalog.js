const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SEPOMEX_URL = 'https://www.correosdemexico.gob.mx/SSLServicios/ConsultaCP/CodigoPostal_Exportar.aspx';
const root = path.join(__dirname, '..');
const geography = require('../../frontend/inegi-state-municipality.json');

function readZipText(buffer) {
  if (buffer.readUInt32LE(0) !== 0x04034b50) throw new Error('SEPOMEX no devolvió un ZIP reconocido.');
  const method = buffer.readUInt16LE(8);
  const compressedSize = buffer.readUInt32LE(18);
  const nameLength = buffer.readUInt16LE(26);
  const extraLength = buffer.readUInt16LE(28);
  const start = 30 + nameLength + extraLength;
  const compressed = buffer.subarray(start, start + compressedSize);
  if (method === 0) return compressed.toString('latin1');
  if (method === 8) return zlib.inflateRawSync(compressed).toString('latin1');
  throw new Error(`Método ZIP de SEPOMEX no soportado: ${method}`);
}

function hiddenInputs(html) {
  const values = {};
  for (const input of html.match(/<input\b[^>]*>/gi) || []) {
    if (!/type=["']hidden["']/i.test(input)) continue;
    const name = input.match(/\bname=["']([^"']+)["']/i)?.[1];
    const value = input.match(/\bvalue=["']([^"']*)["']/i)?.[1] || '';
    if (name) values[name] = value;
  }
  return values;
}

async function main() {
  const page = await fetch(SEPOMEX_URL, { signal: AbortSignal.timeout(30000) });
  if (!page.ok) throw new Error(`No se pudo leer el portal SEPOMEX (${page.status}).`);
  const html = await page.text();
  const form = new URLSearchParams({
    ...hiddenInputs(html), cboEdo: '00', rblTipo: 'txt', 'btnDescarga.x': '5', 'btnDescarga.y': '5',
  });
  const download = await fetch(SEPOMEX_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: SEPOMEX_URL },
    body: form,
    signal: AbortSignal.timeout(120000),
  });
  if (!download.ok) throw new Error(`Falló la descarga del catálogo SEPOMEX (${download.status}).`);
  const rows = readZipText(Buffer.from(await download.arrayBuffer())).split(/\r?\n/);
  const headerIndex = rows.findIndex(row => row.startsWith('d_codigo|d_asenta|d_tipo_asenta|D_mnpio|d_estado|'));
  if (headerIndex < 0) throw new Error('El catálogo SEPOMEX no contiene las columnas esperadas.');
  const stateNames = new Map(geography.states.map(state => [state.code, state.name]));
  const municipalityNames = new Map(geography.municipalities.map(item => [`${item.stateCode}${item.code}`, item.name]));
  const postalCodes = {};
  let unmappedRows = 0;
  for (const line of rows.slice(headerIndex + 1)) {
    if (!line) continue;
    const row = line.split('|');
    const cp = row[0];
    const stateCode = row[7]?.padStart(2, '0');
    const municipalityCode = row[11]?.padStart(3, '0');
    const state = stateNames.get(stateCode);
    const municipality = municipalityNames.get(`${stateCode}${municipalityCode}`);
    if (!/^\d{5}$/.test(cp)) continue;
    if (!state || !municipality) { unmappedRows++; continue; }
    const location = { stateCode, state, municipalityCode, municipality };
    postalCodes[cp] ||= [];
    if (!postalCodes[cp].some(item => item.stateCode === stateCode && item.municipalityCode === municipalityCode)) postalCodes[cp].push(location);
  }
  const count = Object.keys(postalCodes).length;
  if (unmappedRows) throw new Error(`No se actualizó el catálogo: ${unmappedRows} filas no coinciden con las claves INEGI.`);
  if (count < 30000) throw new Error(`Catálogo incompleto: se validaron solo ${count} códigos postales.`);
  const coveredStates = new Set(Object.values(postalCodes).flat().map(location => location.stateCode));
  if (coveredStates.size !== 32) throw new Error('El catálogo no incluye las 32 entidades federativas.');
  const output = path.join(root, 'data/sepomex-postal-codes.json');
  const temp = `${output}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ source: 'SEPOMEX Catálogo Nacional de Códigos Postales; nombres relacionados por claves INEGI', retrievedOn: new Date().toISOString().slice(0, 10), postalCodes }));
  fs.renameSync(temp, output);
  console.log(`Catálogo SEPOMEX actualizado: ${count} códigos postales.`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
