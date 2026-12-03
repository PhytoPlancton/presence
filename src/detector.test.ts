import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findName, normalize, isNameList, pickDifferent } from './detector';

const names = ['Nicolas', 'Nico'];

test('normalize retire accents et ponctuation', () => {
  assert.equal(normalize('  Élodie, tu es là ? '), 'elodie tu es la');
});

test('trouve le prénom exact, quelle que soit la casse', () => {
  assert.equal(findName('NICOLAS ?', names), 'Nicolas');
  assert.equal(findName('Nico, tu nous entends ?', names), 'Nico');
});

test('tolère une faute de transcription', () => {
  assert.equal(findName('Nicolat, tu es là ?', names), 'Nicolas');
  assert.equal(findName('Nikolas ?', names), 'Nicolas');
});

test("n'accroche pas un mot qui contient le prénom", () => {
  assert.equal(findName('Les nicotiniques et la nicotine', names), null);
  assert.equal(findName('On a vu Nicole hier', names), null);
});

test('variante en plusieurs mots', () => {
  assert.equal(findName('Monsieur Nicolas Martin ?', ['Nicolas Martin']), 'Nicolas Martin');
});

test('isNameList repère une énumération de prénoms (hallucination)', () => {
  assert.equal(isNameList('Nicolas, Nico.', names), true);
  assert.equal(isNameList('Nico, Nicolas, Nico', names), true);
  assert.equal(isNameList('Nicolas ?', names), false);
  assert.equal(isNameList('Nicolas, Nico, tu es là ?', names), false);
});

test('pickDifferent évite le précédent', () => {
  for (let i = 0; i < 20; i++) assert.notEqual(pickDifferent(['a', 'b', 'c'], 'a'), 'a');
  assert.equal(pickDifferent(['a'], 'a'), 'a');
  assert.equal(pickDifferent([], undefined), undefined);
});
