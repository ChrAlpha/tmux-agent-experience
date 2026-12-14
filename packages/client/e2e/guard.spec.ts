import { expect } from '@playwright/test'
import { api, ops, test, web } from './helpers'
import { person, session } from './world'

// A test that leaves the world's agents asking or working fails, and the
// test after it finds them idle: one failure stays one, and does not fail
// every test of the minute after it too.
test('fails a test that leaves agents asking or working', async () => {
  test.fail()
  person(`tmag send ${api.session} block2`)
  person(`tmag send ${web.session} sleep`)
  person(`tmag send ${ops.session} block`, 'two')
  await expect.poll(() => [api, web, ops].map((a) => session(a)?.state)).toEqual(['blocked', 'working', 'blocked'])
})

test('finds them idle in the test after it', () => {
  expect([api, web, ops].map((a) => session(a)?.state)).toEqual(['idle', 'idle', 'idle'])
})
