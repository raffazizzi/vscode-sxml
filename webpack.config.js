//@ts-check

'use strict';

const path = require('path');
const webpack = require('webpack');

const tsRules = [
  {
    test: /\.ts$/,
    exclude: /node_modules/,
    use: [
      {
        loader: 'ts-loader'
      }
    ]
  }
];

/**@type {import('webpack').Configuration}*/
const nodeConfig = {
  target: 'node',

  entry: {
    extension: './src/extension.ts',
    schematronWorker: './src/workers/schematronWorker.ts'
  },
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: '[name].js',
    libraryTarget: 'commonjs2',
    devtoolModuleFilenameTemplate: '../[resource-path]'
  },
  devtool: 'source-map',
  externals: {
    vscode: 'commonjs vscode',
    salve: 'salve'
  },
  resolve: {
    extensions: ['.ts', '.js']
  },
  module: {
    rules: tsRules
  }
};

/**@type {import('webpack').Configuration}*/
const webConfig = {
  target: 'webworker',

  entry: {
    extension: { import: './src/extension.ts', library: { type: 'commonjs' } },
    // Started from a blob URL, so it must not be wrapped as a CommonJS module.
    schematronWorker: './src/workers/schematronWorker.ts'
  },
  output: {
    path: path.resolve(__dirname, 'dist/web'),
    filename: '[name].js',
    devtoolModuleFilenameTemplate: '../../[resource-path]'
  },
  devtool: 'source-map',
  externals: {
    vscode: 'commonjs vscode'
  },
  resolve: {
    mainFields: ['browser', 'module', 'main'],
    extensions: ['.ts', '.js'],
    fallback: {
      path: require.resolve('path-browserify'),
      buffer: false,
      child_process: false,
      fs: false,
      url: false,
      util: false,
      worker_threads: false
    }
  },
  plugins: [
    new webpack.ProvidePlugin({
      process: 'process/browser'
    }),
    // Saxon-JS has its own fallback for when require('stream') throws, but not for an empty module.
    new webpack.IgnorePlugin({ resourceRegExp: /^stream$/ }),
    new webpack.NormalModuleReplacementPlugin(/^node:/, (resource) => {
      resource.request = resource.request.replace(/^node:/, '');
    })
  ],
  module: {
    rules: tsRules
  },
  performance: {
    hints: false
  }
};

// The web test bundle is only built for `npm run test-web` (--env webtest), so it is not packaged.
module.exports = (env = {}) =>
  env.webtest
    ? {
        ...webConfig,
        entry: {
          ...webConfig.entry,
          test: { import: './src/web-test/index.ts', library: { type: 'commonjs' } }
        }
      }
    : [nodeConfig, webConfig];
