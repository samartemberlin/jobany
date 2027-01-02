// Loaded into the real career-ops before it starts: every request is answered here, none leaves the machine.
const position = (id, name, office) => `<position><id>${id}</id><name>${name}</name><office>${office}</office></position>`;

const old = position(4, 'Event Manager', 'Sydney').replace('</position>', '<createdAt>2001-01-01</createdAt></position>');
const PERSONIO = `<workzag-jobs>${
  position(1, 'Event Manager', 'Berlin') + position(2, 'Event Manager', 'Munich') + position(3, 'Werkstudent Sales', 'Mumbai, India') + old
}</workzag-jobs>`;

globalThis.fetch = async (input) => {
  const url = new URL(String(input));
  if (url.hostname === 'example-org.jobs.personio.de') return new Response(PERSONIO);
  throw new Error(`no such address in this test: ${url.hostname}`);
};
