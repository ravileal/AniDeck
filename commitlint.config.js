// CommonJS to match the root package (see eslint.config.js for the reason).
module.exports = {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'header-max-length': [2, 'always', 100],
    'body-max-line-length': [0, 'always'],
    'scope-empty': [0, 'always'],
  },
};
