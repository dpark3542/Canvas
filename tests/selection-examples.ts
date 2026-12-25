// User-provided expansion examples are cumulative regression contracts.
export const numericIdentifierExample = {
  text: 'For your next session, I’d revisit 2145D: rebuild it using positive run lengths and a direct construction, then compare the proof and bookkeeping with your original version.',
  get cursor() { return this.text.indexOf('2145D') + 2; },
  get chain() { return ['14', '2145', '2145D', 'revisit 2145D', 'I’d revisit 2145D', 'For your next session, I’d revisit 2145D', this.text]; },
};
