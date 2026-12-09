#!/usr/bin/env bun
/**
 * Measures combining a project's per-folder records in real Chrome (V8 and the File
 * System Access API), on a made-up project of any size. Bun's JavaScriptCore handles
 * memory differently, and a combine that is fine there can run a Chrome tab out of
 * heap on a big project.
 *
 *   1. Start the dev server:  bun dev            (the harness imports /src modules)
 *   2. Run:  bun scripts/chrome-harness/measure-combine.ts [patches-per-folder] [app-url]
 *
 * Writes `_processed/{Alaska,Aquabugs,Madeira,Moths}` with that many patches each into
 * the headless profile's origin-private file system (nothing on your disk is touched),
 * then runs combineProjectPackages and reports time and JS heap at each step: `liveMB`
 * is the heap after a forced garbage collection (what the step really holds), `peakMB`
 * the most seen, garbage included.
 *
 * Measured 2026-12-01 (M-series Mac, OPFS): 400k patches (1 GB of records) 5.1 s and at
 * most 1.5 GB live; 600k 7.8 s, 2.2 GB live (the version before held 3.1 GB). Around
 * 1M patches a combined record file passes V8's ~512 MB string limit and the combine
 * stops cleanly, before writing anything.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'

const [perFolderArg = '50000', appUrl = 'http://localhost:5173/'] = process.argv.slice(2)
const modulePath = '/src/features/data-flow/1.ingest/combine-project-packages.ts'
const perFolder = Number(perFolderArg)
const HERE = import.meta.dir
const out = mkdtempSync(path.join(tmpdir(), 'classify-combine-'))

// Runs in the page: writes the made-up project into OPFS, a few thousand lines per write.
const generate = `(async (perFolder) => {
  const root = await navigator.storage.getDirectory()
  try { await root.removeEntry('Datasets', { recursive: true }) } catch {}
  const project = await root.getDirectoryHandle('Datasets', { create: true })
  const processed = await project.getDirectoryHandle('_processed', { create: true })
  const taxon = { scientificName: 'Diptera', taxonRank: 'order', kingdom: 'Animalia', phylum: 'Arthropoda', class: 'Insecta', order: 'Diptera' }
  const t = performance.now()
  for (const folder of ['Alaska', 'Aquabugs', 'Madeira', 'Moths']) {
    const dir = await processed.getDirectoryHandle(folder, { create: true })
    const records = await dir.getDirectoryHandle('02_records', { create: true })
    const classifications = await dir.getDirectoryHandle('03_classifications', { create: true })
    const open = async (d, name) => (await d.getFileHandle(name, { create: true })).createWritable()
    const dep = folder.toLowerCase() + 'Cam'
    const w = {
      patches: await open(records, 'patches.ndjson'),
      sources: await open(records, 'patch-sources.ndjson'),
      current: await open(records, 'current-classifications.ndjson'),
      bot: await open(classifications, '_bot.ndjson'),
      aq: await open(classifications, 'aq.ndjson'),
    }
    const buf = { patches: [], sources: [], current: [], bot: [], aq: [] }
    const flush = async () => { for (const k of Object.keys(buf)) { if (buf[k].length) await w[k].write(buf[k].join('\\n') + '\\n'); buf[k] = [] } }
    for (let i = 0; i < perFolder; i++) {
      const night = '2026-06-' + String(1 + (i % 28)).padStart(2, '0')
      const photo = dep + '_' + night.replaceAll('-', '_') + '__22_' + String(i % 60).padStart(2, '0') + '_' + i
      const id = photo + '_0_Mothbot_yolo11m_4500_imgsz1600_b1_2024-01-18.pt'
      const nd = dep + '/' + night
      buf.patches.push(JSON.stringify({ patch_id: id, dataset_id: folder, asset_path: nd + '/' + id + '.jpg', media_type: 'image/jpeg', deployment_id: dep, camera_day_id: dep + '__' + night, cluster_id: -1, clustered_at: '2026-06-19__05_58_51_(+0200)' }))
      buf.sources.push(JSON.stringify({ patch_id: id, source_type: 'crop_from_photo', source_photo_id: photo, source_photo_asset_path: nd + '/' + photo + '.jpg', original_bot_detection_path: nd + '/' + photo + '_botdetection.json', original_patch_path: nd + '/' + id + '.jpg', crop_points: [[7468.98974609375, 5184.4521484375], [7485.71923828125, 5190.1], [7400.1, 5100.2], [7390.3, 5150.9]] }))
      buf.current.push(JSON.stringify({ patch_id: id, classifier_id: 'aq', classifier_type: 'human', classification_type: 'accept', label: 'ORDER_Diptera', taxon, morphospecies: null, is_error: false, classified_at: 1781861012661, sourceFile: '03_classifications/aq.ndjson', resolved_from: '03_classifications/aq.ndjson' }))
      buf.bot.push(JSON.stringify({ patch_id: id, classifier_id: 'yolo11m_4500_imgsz1600_b1_2024-01-18.pt', classifier_type: 'bot', classification_type: 'taxon', label: 'ORDER_Diptera', taxon, morphospecies: null, is_error: false, confidence: 0.7282974720001221, classified_at: null, source_bot_detection_id: id + '::mothbot' }))
      buf.aq.push(JSON.stringify({ patch_id: id, classifier_id: 'aq', classifier_type: 'human', classification_type: 'accept', label: 'ORDER_Diptera', taxon, morphospecies: null, is_error: false, classified_at: 1781859219873 }))
      if (buf.patches.length >= 5000) await flush()
    }
    await flush()
    for (const k of Object.keys(w)) await w[k].close()
    const nights = Array.from({ length: 28 }, (_, i) => '2026-06-' + String(1 + i).padStart(2, '0'))
    const put = async (d, name, text) => { const x = await open(d, name); await x.write(text); await x.close() }
    await put(records, 'camera-days.ndjson', nights.map((n) => JSON.stringify({ camera_day_id: dep + '__' + n, deployment_id: dep, night_date: n })).join('\\n') + '\\n')
    await put(records, 'deployments.ndjson', JSON.stringify({ deployment_id: dep, site_id: folder + '/site/' + dep }) + '\\n')
    await put(dir, 'dataset.json', JSON.stringify({ format: 'mothbox-next-dataset', version: 3, dataset_id: folder, folders: { records: '02_records/', classifications: '03_classifications/', patches: '01_patches/' }, records: { patches: '02_records/patches.ndjson' }, classification_sources: ['03_classifications/_bot.ndjson', '03_classifications/aq.ndjson'] }, null, 2))
  }
  let bytes = 0
  const walk = async (d) => { for await (const [, h] of d.entries()) { if (h.kind === 'file') bytes += (await h.getFile()).size; else await walk(h) } }
  await walk(processed)
  return { patches: perFolder * 4, MB: Math.round(bytes / 1e6), ms: Math.round(performance.now() - t) }
})(${perFolder})`

// Runs in the page: the real combine, with time and heap at the start of each step.
const combine = `(async () => {
  const mod = await import(${JSON.stringify(modulePath)})
  const root = await navigator.storage.getDirectory()
  const processed = await (await root.getDirectoryHandle('Datasets')).getDirectoryHandle('_processed')
  if (window.gc) window.gc()
  const heap = () => Math.round(performance.memory.usedJSHeapSize / 1e6)
  const limitMB = Math.round(performance.memory.jsHeapSizeLimit / 1e6)
  const t0 = performance.now()
  const steps = []
  let peak = heap()
  const sampler = setInterval(() => { peak = Math.max(peak, heap()) }, 50)
  try {
    const result = await mod.combineProjectPackages({
      processed,
      projectName: 'Datasets',
      onProgress: (p) => {
        peak = Math.max(peak, heap())
        const key = p.message.startsWith('Combining') ? 'combine' : p.step
        if (!steps.length || steps[steps.length - 1].step !== key) {
          const atS = +((performance.now() - t0) / 1000).toFixed(2)
          window.gc()
          steps.push({ step: key, atS, liveMB: heap() })
        }
      },
    })
    const totalS = +((performance.now() - t0) / 1000).toFixed(2)
    window.gc()
    return { ok: true, patches: result && result.patches, totalS, liveAfterMB: heap(), peakMB: peak, heapLimitMB: limitMB, steps }
  } catch (err) {
    return { ok: false, error: String(err && err.message || err), atS: +((performance.now() - t0) / 1000).toFixed(2), peakMB: peak, heapLimitMB: limitMB, steps }
  } finally {
    clearInterval(sampler)
  }
})()`

const steps = [
  { navigate: appUrl },
  { wait: 1500 },
  { name: 'generate', eval: generate },
  { name: 'combine', eval: combine },
]
const stepsPath = path.join(out, 'steps.json')
writeFileSync(stepsPath, JSON.stringify(steps))
const driver = spawn('bun', [path.join(HERE, 'cdp-drive.ts'), stepsPath], {
  stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, CHROME_EXTRA_ARGS: '--enable-precise-memory-info --js-flags=--expose-gc' },
})
driver.stdout.on('data', (chunk: Buffer) => {
  for (const line of chunk.toString().split('\n')) {
    if (/\[(generate|combine)\]|EXCEPTION|THREW|crash/i.test(line)) console.log(line)
  }
})
await new Promise((r) => driver.on('exit', r))
