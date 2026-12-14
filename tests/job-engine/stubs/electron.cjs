module.exports = {
  app: {
    getPath(name) {
      if (name !== 'userData') throw new Error(`unexpected app.getPath(${name})`)
      return process.env.WORKON_TEST_USER_DATA
    }
  }
}
