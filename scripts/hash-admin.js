import bcrypt from 'bcryptjs';
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
if(!process.stdin.isTTY){console.error('Run interactively in a terminal.');process.exit(1);}
const muted=new Writable({write(_chunk,_enc,cb){cb();}});
const rl=createInterface({input:process.stdin,output:muted,terminal:true});
process.stdout.write('Administrator password (hidden): ');
const password=await rl.question('');rl.close();process.stdout.write('\n');
if(password.length<12||Buffer.byteLength(password)>72){console.error('Password must be 12 characters or more and at most 72 UTF-8 bytes.');process.exit(1);}
console.log(await bcrypt.hash(password,12));
