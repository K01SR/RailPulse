#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

const commands = `sentinel init [contract.json]
sentinel contracts validate [contract.json]
sentinel demo start
sentinel fault inject <scenario> [station]
sentinel benchmark run
sentinel report export [report.json]`;
const sample = {
  name: 'order-fulfilment', trigger: 'invoice.paid', expected: 'parcel.dispatched',
  correlateBy: 'order_id', withinMs: 30000,
};
const [group, action, arg, extra] = process.argv.slice(2);
const endpoint = process.env.SENTINEL_URL ?? 'http://127.0.0.1:4173';
const print = value => console.log(JSON.stringify(value, null, 2));
function compose(...args) {
  const result = spawnSync('docker', ['compose', ...args], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

try {
  switch (group + ' ' + action) {
    case 'contracts validate': {
      const contract = JSON.parse(await readFile(arg ?? 'contract.json', 'utf8'));
      const strings = ['name','trigger','expected','correlateBy'];
      if (!contract || !strings.every(field => typeof contract[field] === 'string' && contract[field].trim()) ||
          !Number.isInteger(contract.withinMs) || contract.withinMs <= 0) throw new Error('Invalid contract definition');
      print({ valid: true, name: contract.name });
      break;
    }
    case 'demo start':
      compose('up', '--build', '-d', '--wait');
      break;
    case 'fault inject': {
      if (!arg) throw new Error('Supply a scenario name');
      const response = await fetch(endpoint + '/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fault: arg, station: extra ?? 'Dadar' }),
        signal: AbortSignal.timeout(5000),
      });
      const payload = await response.json();
      print({ ...payload, responseStatus: response.status });
      if (!payload.id) process.exitCode = 1;
      break;
    }
    case 'benchmark run':
      compose('--profile', 'bench', 'run', '--rm', 'k6');
      break;
    case 'report export': {
      const out = arg ?? 'report.json';
      const response = await fetch(endpoint + '/api/state', { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error('Could not read local sentinel state');
      await writeFile(out, JSON.stringify(await response.json(), null, 2) + '\n', {flag:'wx'});
      console.log('Exported ' + out);
      break;
    }
    default:
      if (group === 'init') {
        const out = action ?? 'contract.json';
        await writeFile(out, JSON.stringify(sample, null, 2) + '\n', {flag:'wx'});
        console.log('Created ' + out);
      } else {
        console.log(commands);
        if (group && group !== '--help') process.exitCode = 1;
      }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
