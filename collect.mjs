// 동행복권에서 로또645와 연금복권720+ 당첨번호를 받아 draws.json, pension.json에 저장해요.
// 동행복권이 공식으로 안내하는 API가 아니라 결과 화면이 쓰는 주소라서, 예고 없이 바뀔 수 있어요.
import { readFile, rename, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { expectedRound, GAMES, parse, serialize, validate } from './lib.mjs'

const HOUR = 3_600_000

async function download(game, fetchFn, wait) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetchFn(game.url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
          Accept: 'application/json, text/javascript, */*; q=0.01',
          'X-Requested-With': 'XMLHttpRequest',
          Referer: game.referer,
        },
        signal: AbortSignal.timeout(30_000),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return parse(game, await res.text())
    } catch (e) {
      if (attempt === 3) throw e
      await wait(attempt * 5000)
    }
  }
}

async function readSaved(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8')).draws
  } catch (e) {
    if (e.code === 'ENOENT') return []
    throw new Error(`저장된 ${path}을 읽지 못했어요: ${e.message}`)
  }
}

export async function collect(game, { dir = '.', now = Date.now(), fetchFn = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const path = `${dir}/${game.file}`
  const previous = await readSaved(path)
  const draws = await download(game, fetchFn, wait)
  validate(game, draws, previous, now)
  const changed = JSON.stringify(draws) !== JSON.stringify(previous)
  if (changed) {
    await writeFile(`${path}.tmp`, serialize(draws, now))
    await rename(`${path}.tmp`, path)
  }
  // 추첨하고 12시간이 지났는데도 새 회차가 없으면 실패로 알려요.
  const due = expectedRound(game, now, 12 * HOUR)
  if (draws.at(-1).n < due) throw new Error(`${due}회 결과가 아직 없어요(최신 ${draws.at(-1).n}회)`)
  return { latest: draws.at(-1).n, changed }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  for (const game of Object.values(GAMES)) {
    try {
      const r = await collect(game)
      console.log(`${game.name}: 최신 ${r.latest}회, ${r.changed ? '저장했어요' : '바뀐 내용이 없어요'}`)
    } catch (e) {
      const why = `${game.name}: ${e.message}${e.cause ? ` (${e.cause.code ?? e.cause.message})` : ''}`
      console.log(process.env.GITHUB_ACTIONS ? `::error title=수집 실패::${why.replace(/\s+/g, ' ')}` : why)
      process.exitCode = 1
    }
  }
}
