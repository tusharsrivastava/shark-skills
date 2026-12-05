/**
 * The paths of the kit that are tests, test data or evals: production code never imports them (.dependency-cruiser.cjs),
 * and the bench record leaves them out of its fingerprint (bench/record.mjs, D-20261205-dd5f).
 */
module.exports = "(\\.test\\.mjs$|/testdata/|^evals/|/rules/cases/|^mods/[^/]+/tests/)";
