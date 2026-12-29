import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { collect } from './collect.mjs'
import { expectedRound, GAMES } from './lib.mjs'

const { lotto, pension } = GAMES
const day = (start, i) => new Date(Date.parse(start) + i * 7 * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '')
const L = (n, over = {}) => ({
  ltEpsd: n, ltRflYmd: day('2002-12-07', n - 1), tm1WnNo: 6, tm2WnNo: 2, tm3WnNo: 3, tm4WnNo: 4, tm5WnNo: 5, tm6WnNo: 1, bnsWnNo: 7,
  ...Object.fromEntries([1, 2, 3, 4, 5].flatMap((r) => [[`rnk${r}WnNope`, r], [`rnk${r}WnAmt`, 1000 * r]])), ...over,
})
const P = (n, over = {}) => ({ psltEpsd: n, psltRflYmd: day('2020-05-07', n - 1), wnBndNo: '3', wnRnkVl: '12345', bnsRnkVl: '000077', ...over })
const now = Date.parse('2002-12-21T20:40:00+09:00') // 로또 3회 추첨 직후
const reply = (body, status = 200) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
const list = (...x) => ({ data: { list: x } })
const run = async (game, body, { dir, at = now, status } = {}) => {
  dir ??= await mkdtemp(join(tmpdir(), 'c-'))
  const r = await collect(game, { dir, now: at, fetchFn: reply(body, status), wait: async () => {} })
  return { ...r, dir, saved: JSON.parse(await readFile(join(dir, game.file), 'utf8')) }
}

test('로또를 받아 저장하고 같은 내용이면 다시 쓰지 않아요', async () => {
  const a = await run(lotto, list(L(3), L(1), L(2)))
  assert.deepEqual(a.saved.draws.map((d) => d.n), [1, 2, 3])
  assert.deepEqual(a.saved.draws[0], { n: 1, d: '2002-12-07', w: [1, 2, 3, 4, 5, 6], b: 7, p: [[1, 1000], [2, 2000], [3, 3000], [4, 4000], [5, 5000]] })
  assert.equal((await run(lotto, list(L(1), L(2), L(3)), { dir: a.dir })).changed, false)
})
test('당첨금이 나중에 채워지면 갱신해요', async () => {
  const a = await run(lotto, list(L(1), L(2), L(3, { rnk1WnAmt: 0 })))
  const b = await run(lotto, list(L(1), L(2), L(3)), { dir: a.dir })
  assert.equal(b.changed, true)
  assert.deepEqual(b.saved.draws[2].p[0], [1, 1000])
})
test('연금복권은 앞자리 0을 지켜요', async () => {
  const at = Date.parse('2020-05-14T19:10:00+09:00')
  const a = await run(pension, { data: { result: [P(1), P(2)] } }, { at })
  assert.deepEqual(a.saved.draws[1], { n: 2, d: '2020-05-14', group: 3, num: '012345', bonus: '000077' })
})
test('연금복권 당첨 매수를 채우고, 실패해도 번호는 저장해요', async () => {
  const at = Date.parse('2020-05-14T19:10:00+09:00')
  const dir = await mkdtemp(join(tmpdir(), 'c-'))
  const rows = [1, 2, 3, 4, 5, 6, 7, 8].map((r) => ({ wnRnk: r, wnTotalCnt: r * 10 }))
  const go = async (counts) => {
    const asked = []
    const fetchFn = async (url) => {
      if (url.includes('WnList')) return Response.json({ data: { result: [P(1), P(2)] } })
      asked.push(url.split('=')[1])
      return counts()
    }
    const r = await collect(pension, { dir, now: at, fetchFn, wait: async () => {} })
    return { ...r, asked, draws: JSON.parse(await readFile(join(dir, 'pension.json'), 'utf8')).draws }
  }
  const a = await go(() => new Response('', { status: 500 }))
  assert.match(a.warning, /2회 당첨 매수/)
  assert.deepEqual(a.draws.map((d) => [d.n, d.cnt]), [[1, undefined], [2, undefined]])
  const pending = await go(() => Response.json({ data: { result: [] } }))
  assert.deepEqual([pending.warning, pending.draws[1].cnt], [null, undefined])
  const b = await go(() => Response.json({ data: { result: rows } }))
  assert.deepEqual([b.asked, b.draws[1].cnt], [['2', '1'], [10, 20, 30, 40, 50, 60, 70, 80]])
  const c = await go(() => assert.fail('이미 채운 회차는 다시 묻지 않아요'))
  assert.deepEqual([c.asked, c.changed], [[], false])
})
test('이상한 응답이면 실패하고 기존 파일을 지켜요', async () => {
  const { dir } = await run(lotto, list(L(1), L(2)))
  const before = await readFile(join(dir, 'draws.json'), 'utf8')
  const bad = {
    차단: '<html>접속 제한</html>', 빈목록: list(), 회차누락: list(L(1), L(3)), 후퇴: list(L(1)),
    범위: list(L(1), L(2), L(3, { bnsWnNo: 46 })), 중복: list(L(1), L(2), L(3, { bnsWnNo: 6 })),
    번호변경: list(L(1), L(2, { bnsWnNo: 8 }), L(3)), 미래: list(L(1), L(2), L(3), L(4)), 빈값: list(L(1), L(2), L(3, { tm1WnNo: null })),
  }
  for (const [name, body] of Object.entries(bad)) {
    await assert.rejects(run(lotto, body, { dir }), undefined, name)
    assert.equal(await readFile(join(dir, 'draws.json'), 'utf8'), before, name)
  }
  await assert.rejects(run(lotto, list(L(1)), { dir, status: 503 }), /HTTP 503/)
})
test('저장 파일이 깨져 있으면 덮어쓰지 않아요', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'c-'))
  await writeFile(join(dir, 'draws.json'), '{')
  await assert.rejects(run(lotto, list(L(1), L(2), L(3)), { dir }), /읽지 못했어요/)
})
test('추첨 12시간 뒤에도 결과가 없으면 알려요', async () => {
  await run(lotto, list(L(1), L(2)))
  await assert.rejects(run(lotto, list(L(1), L(2)), { at: now + 13 * 3_600_000 }), /3회 결과가 아직 없어요/)
})
test('실제 회차 계산이 맞아요', () => {
  assert.equal(expectedRound(lotto, Date.parse('2026-12-28T00:00:00Z')), 1256)
  assert.equal(expectedRound(pension, Date.parse('2026-12-28T00:00:00Z')), 347)
})
