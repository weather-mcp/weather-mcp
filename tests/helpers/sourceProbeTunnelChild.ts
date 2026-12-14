/**
 * Sends one observed request to the URL in argv and prints its records as JSON. It runs as a child
 * process, so that HTTPS_PROXY is set in its environment only. Its second argument is the timeout.
 */
import axios from 'axios';
import { observeRequests } from '../../scripts/sources/probe/observe.js';
import { withRequestDeadline } from '../../src/utils/httpDeadline.js';

const [url = '', timeout = ''] = process.argv.slice(2);
const client = axios.create({ adapter: withRequestDeadline(), maxRedirects: 0, timeout: Number(timeout) });
const { requests } = await observeRequests(() => client.get(url));
process.stdout.write(JSON.stringify(requests));
