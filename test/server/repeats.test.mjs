// What a page shows twice is kept once: the title, the introduction under it, a pull quote.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownData } from './lib.mjs';

ownData({});
const { extractArticle } = await import('../../server/extract.js');

const LONG = 'Το συμβούλιο συζήτησε για ώρες τα έργα στην παραλία, στους δρόμους και στα σχολεία της πόλης, και άκουσε κατοίκους από κάθε γειτονιά. '.repeat(4);
const SAID = 'Η πόλη χρειάζεται νέα σχολεία πριν από τον χειμώνα. Τα χρήματα υπάρχουν ήδη στο ταμείο του δήμου';
const count = (text, part) => text.split(part).length - 1;
const read = (intro, body, item = {}) => extractArticle(`<html><head><title>Η σελίδα | Εφημερίδα</title></head><body><main><article>
  <header><h2>Νέα σχολεία στην πόλη</h2><p>${intro}</p><figure><img src="/a.jpg"><figcaption>Φωτογραφία: Αρχείο</figcaption></figure></header>
  <p>${LONG}</p>${body}<p>${LONG.replace('συζήτησε', 'εξέτασε')}</p></article></main></body></html>`, 'https://paper.example/story', { title: 'Νέα σχολεία στην πόλη', ...item }).content;

test('an introduction that is in the text too goes, also with a link or other marks in it', () => {
  const html = read(SAID, `<p>«Η <a href="/tag">πόλη</a> χρειάζεται νέα σχολεία πριν από τον χειμώνα. Τα χρήματα υπάρχουν ήδη στο ταμείο του δήμου», είπε η δήμαρχος.</p>`);
  assert.equal(count(html, 'Τα χρήματα υπάρχουν'), 1);
  assert.match(html, /είπε η δήμαρχος/, 'the text stays whole');
  assert.match(html, /<img/, 'and so does the picture beside it');
});

test('one that says something more stays', () => {
  const html = read(SAID + '. Οι εργασίες αρχίζουν την άνοιξη.', `<p>${SAID}.</p>`);
  assert.match(html, /Οι εργασίες αρχίζουν/);
  assert.equal(count(html, 'Τα χρήματα υπάρχουν'), 2);
});

test('a pull quote goes, a quote that is only there stays', () => {
  const html = read('Τι αποφασίστηκε χθες.', `<p>${SAID}, σύμφωνα με τη δήμαρχο.</p><blockquote><p>${SAID}</p></blockquote><blockquote><p>Κανείς δεν μας ρώτησε για το πάρκο της γειτονιάς μας.</p></blockquote>`);
  assert.equal(count(html, 'Τα χρήματα υπάρχουν'), 1);
  assert.match(html, /<blockquote>.*Κανείς δεν μας ρώτησε/);
});

test('repeats inside the text stay: a refrain, a credit, a statement quoted before it', () => {
  const refrain = 'Κι όλο γυρίζει ο τροχός, κι όλο γυρίζει η θάλασσα στα μάτια σου.';
  const html = read('Τι αποφασίστηκε χθες.', `<p>${refrain}</p><p>Μια άλλη στροφή.</p><p>${refrain}</p><p>Είπε: «${SAID}».</p><p>Όλη η δήλωση: ${SAID}. Ευχαριστώ.</p>`);
  assert.equal(count(html, 'Κι όλο γυρίζει ο τροχός'), 2);
  assert.equal(count(html, 'Τα χρήματα υπάρχουν'), 2);
});

test('the title is not in the text again, when only the feed has it as the page shows it', () => {
  assert.doesNotMatch(read('Τι αποφασίστηκε χθες.', ''), /Νέα σχολεία στην πόλη/);
});
