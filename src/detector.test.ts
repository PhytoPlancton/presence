import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findName, normalize, isNameList, isSimpleCall, pickDifferent, phon, phonIndex, soundAlikes, isRollCall } from './detector';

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

test('isSimpleCall : appels de présence évidents', () => {
  for (const t of ['Nicolas ?', 'Nicolas, tu es là ?', 'Ok, Nicolas, tu es toujours là ?', 'Nicolas ? Tu nous entends ?',
    'Nicola, tu nous entends?', 'Bon, on passe au point suivant. Nicolas, tu es là ?', 'Nicolas, t\'es avec nous ?']) {
    assert.equal(isSimpleCall(t, 'Nicolas'), true, t);
  }
});

test("isSimpleCall : tout le reste passe par le classifieur", () => {
  for (const t of ['Nicolas, qu\'est-ce que tu en penses ?', 'Nicolas m\'a envoyé le rapport.', 'Comme disait Nicolas, tu es là ?',
    'Nicolas est là ?', 'On attendra Nicolas.', 'Nicolas, tu es là ? Tu peux nous faire le point ?', 'Nicolas Sarkozy était président.']) {
    assert.equal(isSimpleCall(t, 'Nicolas'), false, t);
  }
});

test('nom de famille seul : trouvé via « Prénom Nom » et à la prononciation près', () => {
  const names = ['nicolas', 'nicolas monniot', 'nico'];
  assert.equal(findName('Monniot ?', names), 'monniot');
  assert.equal(findName('Monnio, tu es là ?', names), 'monniot');
  assert.equal(findName('Moniot ?', names), 'monniot');
  assert.equal(findName('Monier ?', names), null);
  assert.equal(findName('Il pleut beaucoup.', names), null);
  assert.equal(isSimpleCall('Monniot ?', 'monniot'), true);
  assert.equal(isSimpleCall('Moniau, tu es là ?', 'monniot'), true);
  assert.equal(phon('Monniot'), phon('moniau'));
});

test('sons proches : mots connus qui se prononcent comme un nom inconnu', () => {
  const idx = phonIndex(['mon', 'io', 'monnier', 'monnot', 'table', 'nicolas']);
  const s = soundAlikes('monniot', idx);
  assert.ok(s.includes('mon io'), s.join(','));
  assert.ok(s.includes('monnot'), s.join(','));
  assert.ok(!s.includes('table'));
});

test("appel de la classe sans ton nom", () => {
  assert.equal(isRollCall("Bon, je fais l'appel."), true);
  assert.equal(isRollCall('Dupont ? Présent. Durand ?'), true);
  assert.equal(isRollCall('Martin ? Présente !'), true);
  assert.equal(isRollCall("On va réviser le présent de l'indicatif."), false);
  assert.equal(isRollCall('Ouvrez vos cahiers page douze.'), false);
  assert.equal(isRollCall("Il m'a fait un appel hier soir."), false);
});
