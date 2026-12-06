import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'

function isUnclosedQuotedField(record, delimiter) {
  let quoted = false
  let atFieldStart = true
  let afterClosingQuote = false

  for (let index = 0; index < record.length; index += 1) {
    const character = record[index]
    if (quoted) {
      if (character !== '"') continue
      if (record[index + 1] === '"') {
        index += 1
      } else {
        quoted = false
        afterClosingQuote = true
      }
      continue
    }

    if (afterClosingQuote) {
      if (character === delimiter) {
        afterClosingQuote = false
        atFieldStart = true
      } else if (!/\s/.test(character)) {
        throw new Error('Unexpected character after a closing quote')
      }
      continue
    }

    if (character === delimiter) {
      atFieldStart = true
    } else if (character === '"') {
      if (!atFieldStart) throw new Error('Quote inside an unquoted CSV field')
      quoted = true
      atFieldStart = false
    } else {
      atFieldStart = false
    }
  }

  return quoted
}

function parseCsvRecord(record, delimiter = ',') {
  const fields = []
  let field = ''
  let quoted = false
  let atFieldStart = true
  let afterClosingQuote = false

  for (let index = 0; index < record.length; index += 1) {
    const character = record[index]
    if (quoted) {
      if (character !== '"') {
        field += character
      } else if (record[index + 1] === '"') {
        field += '"'
        index += 1
      } else {
        quoted = false
        afterClosingQuote = true
      }
      continue
    }

    if (afterClosingQuote) {
      if (character === delimiter) {
        fields.push(field)
        field = ''
        atFieldStart = true
        afterClosingQuote = false
      } else if (!/\s/.test(character)) {
        throw new Error('Unexpected character after a closing quote')
      }
      continue
    }

    if (character === delimiter) {
      fields.push(field)
      field = ''
      atFieldStart = true
    } else if (character === '"') {
      if (!atFieldStart) throw new Error('Quote inside an unquoted CSV field')
      quoted = true
      atFieldStart = false
    } else {
      field += character
      atFieldStart = false
    }
  }

  if (quoted) throw new Error('Unterminated quoted CSV value')
  fields.push(field)
  return fields
}

function getFirstField(record, delimiter) {
  const first = record.split(delimiter, 1)[0].trim()
  return first.replace(/^"|"$/g, '').replace(/""/g, '"')
}

export async function* readCsv(path, { delimiter = ',' } = {}) {
  yield* readCsvStream(createReadStream(path, { encoding: 'utf8' }), path, delimiter)
}

export async function* readCsvStream(input, sourceName, delimiter = ',') {
  if (typeof delimiter !== 'string' || delimiter.length !== 1 || delimiter === '"') {
    throw new Error('CSV delimiter must be one non-quote character.')
  }
  const lines = createInterface({
    input,
    crlfDelay: Infinity,
  })
  let pending = ''
  let headers = null
  let rowNumber = 0

  for await (const line of lines) {
    if (!pending && !line.trim()) continue
    pending = pending ? `${pending}\n${line}` : line

    let hasOpenQuote
    try {
      hasOpenQuote = isUnclosedQuotedField(pending, delimiter)
    } catch (error) {
      if (!headers) throw new Error(`Invalid CSV header row in ${sourceName}: ${error instanceof Error ? error.message : 'malformed CSV'}`)
      rowNumber += 1
      yield {
        row: null,
        rowNumber,
        firstField: getFirstField(pending, delimiter),
        error: error instanceof Error ? error.message : 'Malformed CSV record',
      }
      pending = ''
      continue
    }
    if (hasOpenQuote) continue

    let values
    try {
      values = parseCsvRecord(pending, delimiter)
    } catch (error) {
      if (!headers) throw new Error(`Invalid CSV header row in ${sourceName}: ${error instanceof Error ? error.message : 'malformed CSV'}`)
      rowNumber += 1
      yield {
        row: null,
        rowNumber,
        firstField: getFirstField(pending, delimiter),
        error: error instanceof Error ? error.message : 'Malformed CSV record',
      }
      pending = ''
      continue
    }

    const raw = pending
    pending = ''
    if (!headers) {
      headers = values.map((value, index) => (index === 0 ? value.replace(/^\uFEFF/, '') : value).trim())
      if (!headers.length || headers.some(header => !header) || new Set(headers).size !== headers.length) {
        throw new Error(`Invalid CSV header row in ${path}`)
      }
      continue
    }

    rowNumber += 1
    if (values.length !== headers.length) {
      yield {
        row: null,
        rowNumber,
        firstField: getFirstField(raw, delimiter),
        error: `Expected ${headers.length} columns but found ${values.length}`,
      }
      continue
    }

    yield { row: Object.fromEntries(headers.map((header, index) => [header, values[index]])), rowNumber }
  }

  if (pending) {
    rowNumber += 1
    yield {
      row: null,
      rowNumber,
      firstField: getFirstField(pending, delimiter),
      error: 'Unterminated quoted CSV value at end of file',
    }
  }
  if (!headers) throw new Error(`CSV file is empty: ${sourceName}`)
}

export { parseCsvRecord }
