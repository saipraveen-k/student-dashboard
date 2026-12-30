// Uploads real spreadsheets to the running app and checks the database.
// Needs an empty test database: DATABASE_URL=... JWT_SECRET=... npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const XLSX = require('xlsx');
const { app, prisma } = require('../dist/index');
const { signToken } = require('../dist/middleware/auth');

let server, url;
const token = (role) => signToken({ id: 1, email: `${role}@test.edu`, role });

const student = (n, extra = {}) => ({
  'Roll Number': `test${n}`, Name: `Student ${n}`, Branch: 'cse', Section: 'a',
  Email: `student${n}@test.edu`, 'Semester 1 SGPA': 8, 'Semester 2 SGPA': 9, ...extra,
});
const upload = async (rows, { type = 'xlsx', role = 'admin', query = '' } = {}) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Students');
  const body = new FormData();
  body.append('file', new Blob([XLSX.write(wb, { type: 'buffer', bookType: type === 'xls' ? 'biff8' : type })]), `students.${type}`);
  const res = await fetch(`${url}/api/import/students${query}`, {
    method: 'POST', body, headers: { Authorization: `Bearer ${token(role)}` },
  });
  return { status: res.status, body: await res.json() };
};

before(async () => {
  assert.equal(await prisma.student.count(), 0, 'Use an empty test database');
  server = app.listen(0);
  url = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await prisma.student.deleteMany({ where: { roll_number: { startsWith: 'TEST' } } });
  await prisma.$disconnect();
  server.close();
});

test('.xlsx, .xls and .csv files are saved to the database', async () => {
  for (const [n, type] of ['xlsx', 'xls', 'csv'].entries()) {
    const { status, body } = await upload([student(n)], { type });
    assert.equal(status, 200);
    assert.equal(body.created, 1, type);
    const saved = await prisma.student.findUnique({ where: { roll_number: `TEST${n}` } });
    assert.equal(saved.branch, 'CSE');
    assert.equal(saved.cgpa, 8.5);
  }
});

test('importing a student again updates them', async () => {
  const { body } = await upload([student(0, { Name: 'New Name' })]);
  assert.deepEqual([body.created, body.updated], [0, 1]);
  assert.equal((await prisma.student.findUnique({ where: { roll_number: 'TEST0' } })).name, 'New Name');
});

test('bad rows are reported by line and good rows are kept', async () => {
  const { body } = await upload([student(10), student(11, { Email: 'nope' }), student(10), student(12, { 'Semester 1 SGPA': 11 })]);
  assert.equal(body.created, 1);
  assert.deepEqual(body.errors.map((e) => e.row), [3, 4, 5]);
});

test('a trial run saves nothing', async () => {
  const { body } = await upload([student(20)], { query: '?dryRun=true' });
  assert.equal(body.valid_rows, 1);
  assert.equal(await prisma.student.count({ where: { roll_number: 'TEST20' } }), 0);
});

test('only admins can import', async () => {
  assert.equal((await upload([student(30)], { role: 'faculty' })).status, 403);
});
