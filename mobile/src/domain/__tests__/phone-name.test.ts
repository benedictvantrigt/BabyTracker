/// <reference types="jest" />
import { MAX_PHONE_NAME, cleanPhoneName, phoneNameFor } from '../phone-name';

describe('phone names (#135)', () => {
  it('uses the name set in Partner sync', () => {
    expect(phoneNameFor('Dad’s iPhone', 'iPhone', 'iPhone 16')).toBe('Dad’s iPhone');
  });

  it('falls back to the device name, then the model, then "Phone"', () => {
    expect(phoneNameFor('', 'iPhone', 'iPhone 16')).toBe('iPhone');
    expect(phoneNameFor('   ', null, 'Pixel 9')).toBe('Pixel 9');
    expect(phoneNameFor('', null, null)).toBe('Phone');
  });

  it('keeps a typed name to one short line', () => {
    expect(cleanPhoneName('  Mum’s\n Pixel  ')).toBe('Mum’s Pixel');
    expect(Array.from(cleanPhoneName('é'.repeat(60)))).toHaveLength(MAX_PHONE_NAME);
  });
});
