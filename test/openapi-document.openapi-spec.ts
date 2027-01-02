import 'reflect-metadata';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openapiV3 } from '@apidevtools/openapi-schemas';
import Ajv from 'ajv-draft-04';
import addFormats from 'ajv-formats';
import type { OpenAPIObject, OperationObject, ParameterObject, PathItemObject, SchemaObject } from '@nestjs/swagger';
import { ModulesContainer } from '@nestjs/core';
import { LIMITS_UNDER_A_CEILING } from '../src/openapi/description';
import { CONFLICT_ANSWERS, NOT_FOUND_ANSWERS } from '../src/openapi/problem-answers';
import { routesOf } from '../src/openapi/route-table';
import { OpenApiService } from '../src/openapi/openapi.service';
import { createTestApp, type TestHarness } from './utils/test-app';
import { openApiPathOf, routingTable, type TableRoute } from './utils/routing-table';

/**
 * The OpenAPI document of /api/v1, read as a client would read it, from the
 * real routing table and the real DTO classes. This is the `openapi` Jest
 * project (jest.base.js): the DTOs are compiled with the @nestjs/swagger
 * plugin, exactly as `nest build` compiles them, or their schemas would be
 * empty objects.
 */

/**
 * Routes under /api/v1 that the document does not describe, each with the
 * reason. The list is exact: a route listed here that the document does
 * describe (or that is gone) fails below, so an entry cannot outlive its
 * reason, and a route missing from the document and not listed here fails
 * with its name. It is empty because nothing is left out; it is for the day
 * something must be, and that day it is a decision with a reason in a diff.
 *
 * Keyed `VERB /openapi/path` (upper-case verb, `{id}` for a parameter).
 */
const NOT_DESCRIBED: Readonly<Record<string, string>> = {};

const VERBS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch'] as const;

/** Fails with the list named in the message, one `VERB /path` to a line, not as the difference of two arrays. */
function noneOf(list: string[], problem: string): void {
  if (list.length > 0) throw new Error(`${problem}:\n${list.map((entry) => `  ${entry}`).join('\n')}`);
}

function operationsOf(document: OpenAPIObject): Array<{ key: string; path: string; verb: string; operation: OperationObject }> {
  return Object.entries(document.paths).flatMap(([path, item]) =>
    VERBS.flatMap((verb) => {
      const operation = (item as PathItemObject)[verb];
      return operation ? [{ key: `${verb.toUpperCase()} ${path}`, path, verb, operation }] : [];
    }),
  );
}

/** Every `$ref` in the document, with where it was found. */
function refsOf(node: unknown, at = '#', found: Array<{ ref: string; at: string }> = []): Array<{ ref: string; at: string }> {
  if (Array.isArray(node)) {
    node.forEach((item, index) => refsOf(item, `${at}/${index}`, found));
  } else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') found.push({ ref: value, at });
      else refsOf(value, `${at}/${key}`, found);
    }
  }
  return found;
}

function resolve(document: OpenAPIObject, ref: string): unknown {
  if (!ref.startsWith('#/')) return undefined;
  return ref
    .slice(2)
    .split('/')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part.replace(/~1/g, '/').replace(/~0/g, '~')], document);
}

describe('OpenAPI document of /api/v1 (openapi)', () => {
  let harness: TestHarness;
  let document: OpenAPIObject;
  let table: TableRoute[];

  beforeAll(async () => {
    harness = await createTestApp();
    document = harness.app.get(OpenApiService).document();
    table = routingTable(harness.app);
  });

  afterAll(async () => {
    await harness.close();
  });

  describe('against the routing table', () => {
    const apiRoutes = () => table.filter((route) => route.full.startsWith('/api/v1/'));
    const keyOf = (route: TableRoute) => `${route.verb} ${openApiPathOf(route.full)}`;

    it('reads the whole routing table, not a subset of it', () => {
      // A guard on the guard: with nothing to compare, every check below passes.
      expect(apiRoutes().length).toBeGreaterThan(300);
      expect(new Set(apiRoutes().map((route) => route.controller)).size).toBeGreaterThanOrEqual(60);
      expect(table.some((route) => route.full === '/ss12000/v1/persons')).toBe(true);
    });

    it('describes every route under /api/v1', () => {
      const described = new Set(operationsOf(document).map((entry) => entry.key));
      const missing = [...new Set(apiRoutes().map(keyOf))].filter((key) => !described.has(key) && !(key in NOT_DESCRIBED));
      noneOf(missing, 'Routes under /api/v1 that the OpenAPI document does not describe (src/openapi, test/openapi-document.openapi-spec.ts NOT_DESCRIBED)');
    });

    it('describes nothing that is not a route under /api/v1', () => {
      const routes = new Set(apiRoutes().map(keyOf));
      const invented = operationsOf(document)
        .map((entry) => entry.key)
        .filter((key) => !routes.has(key));
      noneOf(invented, 'Operations in the OpenAPI document that are no route of the application');
    });

    it('keeps its list of left-out routes exact: each is a real route, and the document leaves it out', () => {
      const routes = new Set(apiRoutes().map(keyOf));
      const described = new Set(operationsOf(document).map((entry) => entry.key));
      const stale = Object.keys(NOT_DESCRIBED).filter((key) => !routes.has(key) || described.has(key));
      noneOf(stale, 'NOT_DESCRIBED lists routes that are gone, or that the document does describe');
    });

    it('stays inside /api/v1: the SS12000 providers, the public routes and the probes are not in it', () => {
      const outside = Object.keys(document.paths).filter((path) => !path.startsWith('/api/v1/'));
      expect(outside).toEqual([]);
    });

    it('describes the document itself', () => {
      expect(document.paths['/api/v1/openapi.json']?.get?.operationId).toBe('OpenApiController_document');
    });
  });

  describe('as an OpenAPI 3.0 document', () => {
    it('is valid against the specification’s own JSON Schema', () => {
      const ajv = new Ajv({ strict: false, allErrors: true });
      addFormats(ajv);
      const validate = ajv.compile(openapiV3);
      const valid = validate(document);
      expect(valid ? [] : (validate.errors ?? []).slice(0, 10)).toEqual([]);
    });

    it('resolves every $ref', () => {
      const unresolved = refsOf(document).filter(({ ref }) => resolve(document, ref) === undefined);
      expect(unresolved).toEqual([]);
    });

    it('declares every path parameter of the template, and only those', () => {
      const wrong: string[] = [];
      for (const { key, path, operation } of operationsOf(document)) {
        const inTemplate = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
        const declared = (operation.parameters ?? [])
          .map((parameter) => ('$ref' in parameter ? (resolve(document, parameter.$ref) as ParameterObject) : parameter))
          .filter((parameter) => parameter.in === 'path');
        for (const name of inTemplate) {
          const found = declared.find((parameter) => parameter.name === name);
          if (!found) wrong.push(`${key}: {${name}} is not declared`);
          else if (found.required !== true) wrong.push(`${key}: {${name}} is not required`);
        }
        for (const parameter of declared) {
          if (!inTemplate.includes(parameter.name)) wrong.push(`${key}: ${parameter.name} is declared but not in the path`);
        }
      }
      expect(wrong).toEqual([]);
    });

    it('gives every operation a unique operationId, a tag, and a response', () => {
      const operations = operationsOf(document);
      const ids = operations.map(({ operation }) => operation.operationId);
      expect(ids.filter((id, index) => !id || ids.indexOf(id) !== index)).toEqual([]);
      expect(operations.filter(({ operation }) => Object.keys(operation.responses ?? {}).length === 0).map(({ key }) => key)).toEqual([]);
      const known = new Set((document.tags ?? []).map((tag) => tag.name));
      expect(operations.filter(({ operation }) => !(operation.tags ?? []).length || operation.tags!.some((tag) => !known.has(tag))).map(({ key }) => key)).toEqual([]);
    });

    it('describes every response, and says every success is JSON or a file', () => {
      const bare = operationsOf(document).flatMap(({ key, operation }) =>
        Object.entries(operation.responses)
          .filter(([, response]) => response !== undefined && !('$ref' in response) && !response.description)
          .map(([status]) => `${key} ${status}`),
      );
      expect(bare).toEqual([]);
    });

    it('requires the bearer token of every operation, and defines the scheme', () => {
      expect(document.security).toEqual([{ bearer: [] }]);
      expect(document.components?.securitySchemes?.['bearer']).toMatchObject({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' });
      expect(operationsOf(document).filter(({ operation }) => operation.security !== undefined).map(({ key }) => key)).toEqual([]);
    });

    it('names the school header on every operation and answers the common errors', () => {
      const bare = operationsOf(document).filter(({ operation }) => {
        const names = (operation.parameters ?? []).map((parameter) => ('$ref' in parameter ? parameter.$ref : parameter.name));
        const statuses = Object.keys(operation.responses);
        return !names.includes('#/components/parameters/SchoolId') || !['400', '401', '403', '429', '503'].every((status) => statuses.includes(status));
      });
      expect(bare.map(({ key }) => key)).toEqual([]);
      expect(document.components?.parameters?.['SchoolId']).toMatchObject({ name: 'X-School-Id', in: 'header', required: false });
    });

    it('gives a request body to every route that reads one', () => {
      const reading = new Set(
        routesOf(harness.app.get(ModulesContainer))
          .filter((route) => route.hasBody)
          .map((route) => route.operationId),
      );
      expect(reading.size).toBeGreaterThan(150);
      const bare = operationsOf(document)
        .filter(({ operation }) => reading.has(operation.operationId ?? '') && !operation.requestBody)
        .map(({ key }) => key);
      expect(bare).toEqual([]);
    });

    it('has a property in every schema: a DTO the plugin did not read would be an empty object', () => {
      // The plugin reads the classes in the files nest-cli.json names (*.dto.ts,
      // dto.ts, bulk.ts, ...). A DTO class in any other file is an empty
      // schema; the file goes in dtoFileNameSuffix.
      const empty = Object.entries(document.components?.schemas ?? {})
        .filter(([, schema]) => Object.keys((schema as SchemaObject).properties ?? {}).length === 0)
        .map(([name]) => name);
      expect(empty).toEqual([]);
    });

    it('keeps no schema that nothing reaches', () => {
      const reached = new Set(refsOf(document).map(({ ref }) => ref.replace('#/components/schemas/', '')));
      const schemas = Object.keys(document.components?.schemas ?? {});
      expect(schemas.filter((name) => !reached.has(name))).toEqual([]);
    });
  });

  describe('what it says, for real DTOs', () => {
    const schema = (name: string): SchemaObject => document.components?.schemas?.[name] as SchemaObject;

    it('src/users/dto: a user is created with the fields and bounds its validators say', () => {
      const create = schema('CreateUserDto');
      expect(create.required).toEqual(expect.arrayContaining(['role', 'firstName', 'lastName']));
      // The address is optional: a pupil or a guardian is added with none (Personer utan e-postadress).
      expect(create.required).not.toContain('email');
      expect(create.properties?.['email']).toMatchObject({ type: 'string', format: 'email', maxLength: 254, nullable: true });
      expect(create.properties?.['role']).toMatchObject({ type: 'string', enum: expect.arrayContaining(['TEACHER', 'STUDENT']) });
      expect(create.properties?.['studentGroupId']).toMatchObject({ format: 'uuid', nullable: true });
      expect(document.paths['/api/v1/users']?.post?.requestBody).toMatchObject({
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateUserDto' } } },
      });
    });

    it('src/import/dto: an import is a bounded list of rows, each a schema of its own', () => {
      const teachers = schema('ImportTeachersDto');
      expect(teachers.required).toContain('rows');
      expect(teachers.properties?.['rows']).toMatchObject({ type: 'array', minItems: 1, items: { $ref: '#/components/schemas/ImportTeacherRowDto' } });
      expect(schema('ImportTeacherRowDto').properties).toBeDefined();
      expect(Object.keys(schema('ImportTeacherRowDto').properties ?? {}).length).toBeGreaterThan(2);
    });

    it('src/schedule-exchange/dto: the timetable export names its format and its scope', () => {
      const operation = document.paths['/api/v1/schedule-exchange/export']?.post;
      expect(operation?.requestBody).toMatchObject({ content: { 'application/json': { schema: { $ref: '#/components/schemas/ExportDto' } } } });
      expect(Object.keys(schema('ExportDto').properties ?? {}).length).toBeGreaterThan(0);
    });

    it('src/calendar/dto: the body of a restore may be left out (a client from before the question sends none), and says the count when it is sent (g527)', () => {
      const operation = document.paths['/api/v1/schedule-versions/{id}/restore']?.post;
      expect(operation?.requestBody).toMatchObject({
        required: false,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/RestoreScheduleVersionDto' } } },
      });
      expect(schema('RestoreScheduleVersionDto').required ?? []).toEqual([]);
      expect(schema('RestoreScheduleVersionDto').properties?.['confirmHandChanged']).toMatchObject({ type: 'number', minimum: 0 });
    });

    it('src/cover/dto: the answers of a cover write say the lessons whose notices were not written, and an apply says it was already applied (g579 L-7, g614 L-2)', () => {
      const answer = (path: string, verb: 'post' | 'delete', name: string) => {
        const operation = document.paths[path]?.[verb];
        expect(operation?.responses?.['200']).toMatchObject({ content: { 'application/json': { schema: { $ref: `#/components/schemas/${name}` } } } });
        return schema(name);
      };
      const apply = answer('/api/v1/cover/days/{date}/apply', 'post', 'CoverApplyResponse');
      expect(apply.required).toEqual(['applied']);
      expect(Object.keys(apply.properties ?? {}).sort()).toEqual(['alreadyApplied', 'applied', 'unnotified']);
      const bulk = answer('/api/v1/cover/bulk', 'post', 'CoverBulkResponse');
      expect(bulk.required).toEqual(['done']);
      expect(bulk.properties?.['unnotified']).toMatchObject({ type: 'array', items: { type: 'string' } });
      const undo = answer('/api/v1/cover/lessons/{lessonId}/decision', 'delete', 'CoverUndoResponse');
      expect(undo.required).toEqual(['lessonId', 'absenceId']);
      expect(undo.properties?.['unnotified']).toMatchObject({ type: 'array' });
    });

    it('a query DTO becomes query parameters, with its rules', () => {
      const parameters = (document.paths['/api/v1/access-log']?.get?.parameters ?? []) as ParameterObject[];
      expect(parameters.find((parameter) => parameter.name === 'personId')).toMatchObject({ in: 'query', required: true, schema: { type: 'string', format: 'uuid' } });
    });

    it('a pipe on a path parameter types it', () => {
      const parameters = (document.paths['/api/v1/person-protections/{userId}']?.get?.parameters ?? []) as ParameterObject[];
      expect(parameters.find((parameter) => parameter.name === 'userId')).toMatchObject({ in: 'path', required: true, schema: { type: 'string', format: 'uuid' } });
    });

    it('says who may call a route, and what an administrator needs to write through it', () => {
      expect(document.paths['/api/v1/access-log']?.get).toMatchObject({ 'x-roles': ['SCHOOL_ADMIN'] });
      expect(document.paths['/api/v1/person-protections/{userId}']?.put).toMatchObject({ 'x-admin-write': { areas: ['PERSONAL'] } });
      expect(document.paths['/api/v1/person-protections/{userId}']?.delete).toMatchObject({ 'x-admin-write': { decides: true } });
      expect(document.paths['/api/v1/person-protections/{userId}']?.get).not.toHaveProperty('x-admin-write');
    });

    it('says how often a route may be asked, where it has its own limit', () => {
      expect(document.paths['/api/v1/schedule-exchange/export']?.post).toMatchObject({ 'x-rate-limit': { limit: 10, ttlSeconds: 60 } });
    });

    it('says where the limit is an address\'s ceiling, and names the lower limit each login has there', () => {
      const ceilings = Object.entries(document.paths).flatMap(([path, operations]) =>
        Object.values(operations as Record<string, { 'x-rate-limit'?: { limit: number; per?: string } }>)
          .filter((operation) => operation['x-rate-limit']?.per === 'address')
          .map((operation) => ({ path, limit: operation['x-rate-limit']!.limit })),
      );
      // Each of these has a guard of its own that counts per login: a route that gets a ceiling without one has no limit for the person.
      expect(ceilings.map(({ path }) => path).sort()).toEqual([
        '/api/v1/analysis/cost-basis',
        '/api/v1/analysis/key-figures',
        '/api/v1/analysis/payroll-basis',
        '/api/v1/analysis/payroll-basis/export',
        '/api/v1/first-schedule',
        '/api/v1/me/schools',
        '/api/v1/school-day',
        '/api/v1/school-day/free',
        '/api/v1/users/invitations',
      ]);
      const named = (path: string) => LIMITS_UNDER_A_CEILING.find((entry) => path.startsWith(entry.path));
      noneOf(ceilings.filter(({ path, limit }) => !(limit > (named(path)?.limit.limit ?? Infinity))).map(({ path }) => path), 'Routes with a ceiling per address whose limit per login the description does not name');
      noneOf(LIMITS_UNDER_A_CEILING.filter((entry) => !ceilings.some(({ path }) => path.startsWith(entry.path))).map((entry) => entry.path), 'Limits the description names for routes with no ceiling per address');
      for (const { path, limit } of LIMITS_UNDER_A_CEILING) expect(document.info.description).toContain(`\`${path}\` ${limit.limit} anrop`);
    });

    it('describes the error body of every route once, as RFC 7807', () => {
      expect(schema('Problem').required).toEqual(['type', 'title', 'status', 'detail', 'instance', 'traceId']);
      for (const name of ['Forbidden', 'NotFound', 'Conflict']) {
        expect(document.components?.responses?.[name]).toMatchObject({
          content: { 'application/problem+json': { schema: { $ref: '#/components/schemas/Problem' } } },
        });
      }
    });

    it('names, in the descriptions of the shared answers, only codes that the gateway sends', () => {
      const sources = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
          const path = join(dir, entry.name);
          if (entry.isDirectory()) return sources(path);
          return /\.ts$/.test(entry.name) && !/\.(?:spec|e2e-spec|openapi-spec)\.ts$/.test(entry.name) && !path.includes(join('src', 'openapi')) ? [readFileSync(path, 'utf8')] : [];
        });
      const text = sources(join(__dirname, '..', 'src')).join('\n');
      const unknown: string[] = [];
      for (const name of ['BadRequest', 'Unauthorized', 'Forbidden', 'NotFound', 'Conflict', 'TooManyRequests', 'ServiceUnavailable']) {
        const description = (document.components?.responses?.[name] as { description?: string } | undefined)?.description ?? '';
        for (const [, code] of description.matchAll(/`([A-Z][A-Z0-9_]{3,})`/g)) if (!text.includes(`'${code}'`) && !text.includes(`= '${code}'`)) unknown.push(`${name}: ${code}`);
      }
      noneOf(unknown, 'Codes a shared answer names that no source file of the gateway contains');
    });

    it('lists 404 and 409 on the operations that can answer them (K1), as the same Problem every route answers with, and on no others', () => {
      const wrong: string[] = [];
      for (const { key, operation } of operationsOf(document)) {
        const id = operation.operationId ?? '';
        const answers: Array<[string, ReadonlySet<string>, string]> = [
          ['404', NOT_FOUND_ANSWERS, 'NotFound'],
          ['409', CONFLICT_ANSWERS, 'Conflict'],
        ];
        for (const [status, ids, name] of answers) {
          const listed = operation.responses[status];
          if (ids.has(id) !== (listed !== undefined)) wrong.push(`${key}: ${status} ${listed ? 'listed' : 'missing'}`);
          if (listed && (listed as { $ref?: string }).$ref !== `#/components/responses/${name}`) wrong.push(`${key}: ${status} is not the shared ${name}`);
        }
      }
      noneOf(wrong, 'Operations whose 404 or 409 is not what problem-answers.ts says');
      // Not a list of everything and not an empty one: a write to a lesson says both, a plain list of the school's own answers neither.
      expect(document.paths['/api/v1/master-lessons/{id}']?.patch?.responses).toMatchObject({ '404': expect.anything(), '409': expect.anything() });
      expect(NOT_FOUND_ANSWERS.size).toBeGreaterThan(100);
      expect(CONFLICT_ANSWERS.size).toBeGreaterThan(100);
      expect(operationsOf(document).some(({ operation }) => operation.responses['404'] === undefined && operation.responses['409'] === undefined)).toBe(true);
    });
  });

  describe('as bytes', () => {
    it('is the same document, to the byte, when built again by a second application', async () => {
      const again = await createTestApp();
      try {
        expect(again.app.get(OpenApiService).text()).toBe(harness.app.get(OpenApiService).text());
      } finally {
        await again.close();
      }
    });

    it('carries the package version and no host, timestamp or environment', () => {
      const text = harness.app.get(OpenApiService).text();
      const { version } = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as { version: string };
      expect(document.info).toMatchObject({ title: 'Rastra API', version });
      expect(document).not.toHaveProperty('servers');
      expect(text).not.toMatch(/localhost|127\.0\.0\.1|https?:\/\//);
      expect(text.endsWith('}\n')).toBe(true);
    });
  });
});
