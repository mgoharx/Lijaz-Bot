const escapeVcard = value => String(value || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, ' ').replace(/;/g, '\\;').replace(/,/g, '\\,')

export function ownerContact(config) {
  const number = String(config.ownerPhone || '').replace(/[^\d+]/g, '')
  if (!/^\+[1-9]\d{6,14}$/.test(number)) return null
  const name = String(config.ownerName || 'Lijaz').replace(/[\r\n]/g, ' ').trim() || 'Lijaz'
  const digits = number.slice(1)
  const vcard = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    'N:' + escapeVcard(name) + ';;;;',
    'FN:' + escapeVcard(name),
    'TEL;type=CELL;type=VOICE;waid=' + digits + ':' + number,
    'END:VCARD'
  ].join('\r\n')
  return { contacts: { displayName: name, contacts: [{ displayName: name, vcard }] } }
}
