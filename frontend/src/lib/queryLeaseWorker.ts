/** The lease renewal clock: a steady tick a dedicated worker emits,
 *  immune to the main-thread timer throttling background tabs get. */
setInterval(() => {
  postMessage('tick')
}, 3000)
