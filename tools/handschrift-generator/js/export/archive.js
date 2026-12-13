/*
 * Builder for NSKeyedArchiver / GLKeyedArchiver object graphs (the write side).
 *
 * Port of gnnote/notability/archivebuilder.py (Python), Copyright (c) 2026 Jakub Fabrici,
 * MIT License; see LICENSE-gnnote.txt in this folder.
 *
 * The result of dumps() is a binary plist of the shape
 *   { $version: 100000, $archiver: 'GLKeyedArchiver' | 'NSKeyedArchiver',
 *     $top: { $0: UID(1) } | { root: UID(1) }, $objects: ['$null', <root dict>, ...] }
 * $objects[0] is always '$null'; ArchiveBuilder.NULL (UID 0) encodes nil. Plain strings are
 * interned; scalars (ints, Reals, bools, bytes) may be stored inline in a dict.
 */
import { UID, Real, dumpBinaryPlist } from './bplist.js';
import { utf8 } from './util.js';

export const APPLE_EPOCH_OFFSET = 978307200.0;
export const INT64_MAX = 9223372036854775807n;

const CLASS_CHAINS = {
  NoteTakingSession: ['NoteTakingSession', 'NSObject'],
  FormattedString: ['FormattedString', 'NSObject'],
  HandwritingObject: ['HandwritingObject', 'NSObject'],
  InkedSpatialHash: null, // the 10.4 template registers it without $classes
  NBReflowStateLocked: ['NBReflowStateLocked', 'NBReflowState', 'NSObject'],
  NBReflowStateReflowable: ['NBReflowStateReflowable', 'NBReflowState', 'NSObject'],
  NBAttributedString: ['NBAttributedString', 'NSObject'],
  NBCPEventManager: ['NBCPEventManager', 'NSObject'],
  PDFFile: ['PDFFile', 'NSObject'],
  SessionInfo: ['SessionInfo', 'NSObject'],
  UIColor: ['UIColor', 'NSObject'],
  NSDate: ['NSDate', 'NSObject'],
  NSArray: ['NSArray', 'NSObject'],
  NSMutableArray: ['NSMutableArray', 'NSArray', 'NSObject'],
  NSDictionary: ['NSDictionary', 'NSObject'],
  NSMutableDictionary: ['NSMutableDictionary', 'NSDictionary', 'NSObject'],
  NSMutableString: ['NSMutableString', 'NSString', 'NSObject'],
};

/** Number formatting like Cocoa's NSStringFromCGPoint (no trailing zeros). */
function num(value) {
  const v = Number(value);
  return String(v);
}

export function pointString(x, y) {
  return '{' + num(x) + ', ' + num(y) + '}';
}

export const sizeString = pointString;

export function rangeString(location, length) {
  return '{' + Math.trunc(location) + ', ' + Math.trunc(length) + '}';
}

/** 'r,g,b,a' with 15 decimals (the ...CrossPlatform keys). */
export function colorString(r, g, b, a) {
  return [r, g, b, a].map((c) => Number(c).toFixed(15)).join(',');
}

export class ArchiveBuilder {
  constructor(archiver = 'GLKeyedArchiver', topKey = '$0') {
    this.archiver = archiver;
    this.topKey = topKey;
    this.objects = ['$null'];
    this.classes = new Map();
    this.strings = new Map();
    this.root = null;
    this.NULL = new UID(0);
  }

  add(obj) {
    this.objects.push(obj);
    return new UID(this.objects.length - 1);
  }

  reserve() {
    return this.add(null);
  }

  fill(uid, obj) {
    this.objects[uid.n] = obj;
    return uid;
  }

  setRoot(uid) {
    this.root = uid;
  }

  cls(name) {
    if (this.classes.has(name)) return this.classes.get(name);
    const entry = { $classname: name };
    const chain = CLASS_CHAINS[name];
    if (chain) entry.$classes = chain.slice();
    const uid = this.add(entry);
    this.classes.set(name, uid);
    return uid;
  }

  string(text) {
    if (this.strings.has(text)) return this.strings.get(text);
    const uid = this.add(text);
    this.strings.set(text, uid);
    return uid;
  }

  /** NSMutableString in the NS.bytes (default) or NS.string encoding. */
  mutableString(text, asBytes = true) {
    const payload = asBytes ? { 'NS.bytes': utf8(text) } : { 'NS.string': text };
    payload.$class = this.cls('NSMutableString');
    return this.add(payload);
  }

  object(classname, fields, uid = null) {
    const payload = Object.assign({}, fields);
    payload.$class = this.cls(classname);
    if (uid) return this.fill(uid, payload);
    return this.add(payload);
  }

  array(items, mutable = false) {
    return this.object(mutable ? 'NSMutableArray' : 'NSArray', { 'NS.objects': Array.from(items) });
  }

  /** pairs: [[key, value], ...]; string keys are interned, numbers added as objects. */
  dictionary(pairs, mutable = true) {
    const keys = [];
    const values = [];
    for (const [key, value] of pairs) {
      if (typeof key === 'string') keys.push(this.string(key));
      else if (key instanceof UID) keys.push(key);
      else keys.push(this.add(key));
      values.push(value);
    }
    return this.object(mutable ? 'NSMutableDictionary' : 'NSDictionary', {
      'NS.keys': keys,
      'NS.objects': values,
    });
  }

  date(unixSeconds) {
    return this.object('NSDate', { 'NS.time': new Real(Number(unixSeconds) - APPLE_EPOCH_OFFSET) });
  }

  dumps() {
    if (!this.root) throw new Error('archive root not set');
    const top = {};
    top[this.topKey] = this.root;
    return dumpBinaryPlist({
      $version: 100000,
      $archiver: this.archiver,
      $top: top,
      $objects: this.objects,
    });
  }
}
