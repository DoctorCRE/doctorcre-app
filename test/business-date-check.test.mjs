import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountDateInput } from '../src/ui/date-input.ts';
import { businessDay, businessDateChoices, overnightCutoff, parseBusinessDate } from '../js/business-date.js';
import { localToday, toDay } from '../js/calendar-model.js';

for (const [instant,day,cutoff] of [
  ['2026-10-24T04:59:59Z','2026-10-23','2026-10-22T22:00:00.000Z'],
  ['2026-10-24T05:00:00Z','2026-10-24','2026-10-23T22:00:00.000Z'],
  ['2026-01-24T05:59:59Z','2026-01-23','2026-01-22T23:00:00.000Z'],
  ['2026-01-24T06:00:00Z','2026-01-24','2026-01-23T23:00:00.000Z'],
  ['2026-03-08T07:59:59Z','2026-03-08','2026-03-07T23:00:00.000Z'],
  ['2026-03-08T08:00:00Z','2026-03-08','2026-03-07T23:00:00.000Z'],
  ['2026-03-09T13:00:00Z','2026-03-09','2026-03-08T22:00:00.000Z'],
  ['2026-11-01T06:59:59Z','2026-11-01','2026-10-31T22:00:00.000Z'],
  ['2026-11-01T07:00:00Z','2026-11-01','2026-10-31T22:00:00.000Z'],
  ['2026-11-02T14:00:00Z','2026-11-02','2026-11-01T23:00:00.000Z'],
]) test(`Chicago calendar and overnight boundary at ${instant}`,()=>{
  const now=new Date(instant);
  assert.equal(businessDay(now),day);assert.equal(businessDay(now),day);assert.equal(localToday(now),day);
  assert.equal(overnightCutoff(now),cutoff);
});

test('date-only and serialized DATE values keep their day while due eligibility uses Chicago',()=>{
  const section=items=>({state:items.length?'ready':'empty',items});
  const data={sponsor:'joe',sections:{today:section([{id:'demo-action',item_kind:'next_action',subject_type:'person',what:'Demo midnight action',due_on:'2026-10-24T00:00:00.000Z'}]),deals:section([]),loops:section([])}};
  assert.equal(toDay(data.sections.today.items[0].due_on),'2026-10-24');
});

const opening = new Date('2026-12-01T05:59:59Z'); // Still Monday, Nov 30 in Central.

test('the five choices use the Central date across month and year boundaries', () => {
  assert.deepEqual(businessDateChoices(opening), [
    { label: 'Today', day: '2026-11-30' },
    { label: 'Tomorrow', day: '2026-12-01' },
    { label: 'Next Monday', day: '2026-12-07' },
    { label: 'In 2 weeks', day: '2026-12-14' },
    { label: 'End of month', day: '2026-11-30' },
  ]);
  const yearEnd = new Date('2027-01-01T05:59:59Z');
  assert.equal(businessDateChoices(yearEnd)[1].day, '2027-01-01');
  assert.equal(businessDateChoices(new Date('2027-01-01T06:00:00Z'))[0].day, '2027-01-01');
  assert.equal(businessDateChoices(new Date('2026-11-29T15:00:00Z'))[2].day, '2026-11-30');
  assert.equal(businessDateChoices(new Date('2027-03-14T05:59:59Z'))[1].day, '2027-03-14');
});

test('Q22 resolves bare names within the Central week or year and asks before rollover', () => {
  assert.deepEqual(parseBusinessDate(' Fri ', opening), { status: 'ready', day: '2026-12-04' });
  assert.deepEqual(parseBusinessDate('dec 4', opening), { status: 'ready', day: '2026-12-04' });
  assert.deepEqual(parseBusinessDate('mon', opening), { status: 'ambiguous', needs: 'date' });
  const thursday = new Date('2026-12-03T15:00:00Z');
  assert.deepEqual(parseBusinessDate('mon', thursday), { status: 'ambiguous', needs: 'date' });
  const yearEnd = new Date('2027-01-01T05:59:59Z');
  assert.deepEqual(parseBusinessDate('jan 1', yearEnd), { status: 'ambiguous', needs: 'year' });
  assert.deepEqual(parseBusinessDate('jan 1 2027', yearEnd), { status: 'ready', day: '2027-01-01' });
  assert.deepEqual(parseBusinessDate('1/2', opening), { status: 'ambiguous', needs: 'date' });
});

test('explicit calendar dates preserve the typed day and impossible dates are refused', () => {
  assert.deepEqual(parseBusinessDate('2024-02-29', opening), { status: 'ready', day: '2024-02-29' });
  assert.deepEqual(parseBusinessDate('February 29, 2024', opening), { status: 'ready', day: '2024-02-29' });
  for (const text of ['2026-02-29', 'Apr 31 2026', 'Dec 0', '02/31/2026', '2026-12-04T00:00:00Z', 'Friday-ish']) {
    assert.deepEqual(parseBusinessDate(text, opening), { status: 'invalid' }, text);
  }
  assert.deepEqual(parseBusinessDate(' ', opening), { status: 'empty' });
});

test('the standalone editor previews selections and keeps invalid input out of the save value', () => {
  const { document, Event } = new JSDOM('<form></form>').window;
  const form = document.querySelector('form');
  const changes = [];
  mountDateInput(form, {
    label: 'Due date',
    now: opening,
    allows: (day) => day >= '2026-12-01',
    onChange: (day) => changes.push(day),
  });
  const type = form.querySelector('input[type="text"]');
  assert.equal(type.labels[0].textContent, 'Due date');
  const calendar = form.querySelector('input[type="date"]');
  const preview = form.querySelector('output');
  const chip = (label) => [...form.querySelectorAll('button')].find(button => button.textContent === label);
  const enter = (value) => {
    type.value = value;
    type.dispatchEvent(new Event('input'));
  };

  assert.equal(chip('Today').disabled, true);
  chip('Tomorrow').click();
  assert.match(preview.textContent, /Dec.*1.*2026/);
  assert.equal(changes.at(-1), '2026-12-01');
  enter('fri');
  assert.equal(changes.at(-1), '2026-12-04');
  enter('mon');
  assert.match(preview.textContent, /specific date/i);
  assert.equal(changes.at(-1), undefined);
  assert.equal(form.checkValidity(), false);
  enter('jan 1');
  assert.match(preview.textContent, /year/i);
  enter('2026-11-29');
  assert.equal(changes.at(-1), undefined);
  assert.equal(form.checkValidity(), false);
  calendar.value = '2026-12-06';
  calendar.dispatchEvent(new Event('input'));
  assert.equal(form.checkValidity(), true);
  assert.equal(changes.at(-1), '2026-12-06');
  enter('');
  assert.equal(changes.at(-1), null);
});
