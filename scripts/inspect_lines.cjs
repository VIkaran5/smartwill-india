const fs = require('fs');
const content = fs.readFileSync('api/evaluate-legal.js', 'utf8');
const lines = content.split('\n');
for (let i = 510; i < 530; i++) {
  console.log(i + 1, JSON.stringify(lines[i]));
}
