import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readPrompt } from './terminal-prompt'

test('a permission question with its command and choices', () => {
  assert.deepEqual(readPrompt([
    '⏺ eski metin', '────────────', ' Bash command', '', '   rm -r dist', '   Delete the build', '',
    ' Do you want to proceed?', ' ❯ 1. Yes', "   2. Yes, and don't ask again", '   3. No', '', ' Esc to cancel',
  ]), {
    question: 'Bash command\nrm -r dist\nDelete the build\nDo you want to proceed?',
    options: [{ key: '1', label: 'Yes' }, { key: '2', label: "Yes, and don't ask again" }, { key: '3', label: 'No' }],
  })
})

test('the pointer may be on a later choice, choices may have notes and a frame', () => {
  assert.deepEqual(readPrompt(['│ Hangi renk? │', '│   1. Mavi │', '│      sakin │', '│ ❯ 2. Yeşil │', '╰────╯'])?.options,
    [{ key: '1', label: 'Mavi' }, { key: '2', label: 'Yeşil' }])
})

test('numbered text without a pointer is not a question, nor is an empty input line', () => {
  assert.equal(readPrompt(['1. önce bu', '2. sonra şu', '❯ ']), null)
})
