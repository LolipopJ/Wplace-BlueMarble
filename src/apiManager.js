/** ApiManager class for handling API requests, responses, and interactions.
 * Note: Fetch spying is done in main.js, not here.
 * @class ApiManager
 * @since 0.11.1
 */

import TemplateManager from "./templateManager.js";
import { consoleCSS, consoleError, consoleWarn, escapeHTML, localizeNumber, numberToEncoded, serverTPtoDisplayTP } from "./utils.js";

// Capture fetch before Blue Marble wraps page requests so manual refresh is handled once.
const fetchUserData = window.fetch.bind(window);

export default class ApiManager {

  /** Constructor for ApiManager class
   * @param {string} name - The name of the userscript
   * @param {string} version - The version of the userscript
   * @param {TemplateManager} templateManager 
   * @since 0.11.34
   */
  constructor(name, version, templateManager) {

    this.name = name; // Name of userscript
    this.version = version; // Verison of userscript

    this.templateManager = templateManager;
    this.chargeRefillTimerID = ''; // Contains the Charge refill timer element ID attribute so we can update the timer.
    this.coordsTilePixel = []; // Contains the last detected tile/pixel coordinate pair requested
    this.templateCoordsTilePixel = []; // Contains the last "enabled" template coords
  }

  /** Requests the current Wplace user data and refreshes the overlay.
   * @param {Overlay} overlay - The Overlay class instance
   */
  async refreshUserData(overlay) {
    try {
      const response = await fetchUserData('https://backend.wplace.live/me', {
        credentials: 'include',
        cache: 'no-store'
      });
      if (!response.ok) {throw new Error(`Wplace returned HTTP ${response.status}`);}
      if (this.#updateUserData(overlay, await response.json())) {
        overlay.handleDisplayStatus('Droplets and charges refreshed.');
      }
    } catch (error) {
      consoleWarn('Could not refresh Wplace user data:', error);
      overlay.handleDisplayError('Could not refresh Droplets and charges. Check your connection and Wplace login, then try again.');
    }
  }

  /** Applies user data from either a manual or an intercepted request.
   * @param {Overlay} overlay - The Overlay class instance
   * @param {Object} dataJSON - The response from /me
   * @returns {boolean} Whether the user data was applied
   */
  #updateUserData(overlay, dataJSON) {
    const status = dataJSON?.['status'];
    const chargeData = dataJSON?.['charges'];
    if ((status && !String(status).startsWith('2')) || !Number.isFinite(dataJSON?.['droplets']) || !chargeData) {
      overlay.handleDisplayError('Could not read Wplace user data. Make sure you are logged in and try again.');
      return false;
    }

    const nextLevelPixels = Math.ceil(Math.pow(Math.floor(dataJSON['level']) * Math.pow(30, 0.65), (1/0.65)) - dataJSON['pixelsPainted']);
    console.debug(`%c${this.name}%c: User reportedly has the User ID #${dataJSON['id']}`, consoleCSS.BLUE, consoleCSS.RESET, consoleCSS.CYAN, consoleCSS.RESET);
    if (!!dataJSON['id'] || dataJSON['id'] === 0) {
      console.debug(`%c${this.name}%c: User ID when encoded: "%c${numberToEncoded(dataJSON['id'])}%c"`, consoleCSS.BLUE, consoleCSS.RESET, consoleCSS.CYAN, consoleCSS.RESET);
    }
    this.templateManager.userID = dataJSON['id'];
    this.templateManager.userChargeData = chargeData;

    const chargeRefillTimer = document.getElementById(this.chargeRefillTimerID);
    if (chargeRefillTimer) {
      chargeRefillTimer.dataset['endDate'] = Date.now() + ((chargeData['max'] - chargeData['count']) * chargeData['cooldownMs']);
    }

    overlay.updateInnerHTML('bm-user-droplets', `Droplets: <b>${localizeNumber(dataJSON['droplets'])}</b>`);
    overlay.updateInnerHTML('bm-user-nextlevel', `Next level in <b>${localizeNumber(nextLevelPixels)}</b> pixel${nextLevelPixels == 1 ? '' : 's'}`);
    return true;
  }

  /** Determines if the spontaneously received response is something we want.
   * Otherwise, we can ignore it.
   * Note: Due to aggressive compression, make your calls like `data['jsonData']['name']` instead of `data.jsonData.name`
   * 
   * @param {Overlay} overlay - The Overlay class instance
   * @since 0.11.1
  */
  spontaneousResponseListener(overlay) {
    
    // Triggers whenever new information about Wplace is received.
    // These events do not need responses.
    document.addEventListener('BM_NEWS_STREAM', async (event) => {

      const data = event.detail; // The message body
      const dataJSON = data['jsonData']; // The JSON response, if any

      // If the message body does not exist, return early
      // If the message was NOT intended for Blue Marble, or everyone, then return early
      if (!data || !(data['source']?.includes('blue-marble') || data['source']?.includes('*'))) {return;}

      // Return early if the message was not meant for this event listener
      if (!data['endpoint'] || !data['jsonData']) {return;}

      // Trims endpoint to the second to last non-number, non-null directory.
      // E.g. "wplace.live/api/pixel/0/0?payload" -> "pixel"
      // E.g. "wplace.live/api/files/s0/tiles/0/0/0.png" -> "tiles"
      const endpointText = data['endpoint']?.split('?')[0].split('/').filter(s => s && isNaN(Number(s))).filter(s => s && !s.includes('.')).pop();

      console.debug(`%c${this.name}%c: Received NEWS message about "%c${endpointText}%c"`, consoleCSS.BLUE, consoleCSS.RESET, consoleCSS.MAGENTA, consoleCSS.RESET);

      // Each case contains information Blue Marble can use, but does not require a event/message response
      switch (endpointText) {

        case 'me': // Request to retrieve user data
          this.#updateUserData(overlay, dataJSON);
          break;

        case 'pixel': // Request to retrieve pixel data
          const coordsTile = data['endpoint'].split('?')[0].split('/').filter(s => s && !isNaN(Number(s))); // Retrieves the tile coords as [x, y]
          const payloadExtractor = new URLSearchParams(data['endpoint'].split('?')[1]); // Declares a new payload deconstructor and passes in the fetch request payload
          const coordsPixel = [payloadExtractor.get('x'), payloadExtractor.get('y')]; // Retrieves the deconstructed pixel coords from the payload
          
          // Are there two coordinates of each type, and are they within range?
          const coordsTileIsValid = ((coordsTile.length === 2) && (coordsTile.every((coord) => (Number(coord) <= 2047) && (Number(coord) >= 0) && (coord !== null) && (coord !== ''))));
          const coordsPixelIsValid = ((coordsPixel.length === 2) && (coordsPixel.every((coord) => (Number(coord) <= 999) && (Number(coord) >= 0) && (coord !== null) && (coord !== ''))));

          // Don't save the coords if there are previous coords that could be used
          if (this.coordsTilePixel.length && (!coordsTileIsValid || !coordsPixelIsValid)) {
            overlay.handleDisplayError(`Coordinates are malformed!\nDid you try clicking the canvas first?\nReceived: ${coordsTile?.[0]}, ${coordsTile?.[1]}, ${coordsPixel?.[0]}, ${coordsPixel?.[1]}`);
            return; // Returns early
          }
          
          this.coordsTilePixel = [...coordsTile, ...coordsPixel]; // Combines the two arrays such that [x, y, x, y]
          
          const displayTP = serverTPtoDisplayTP(coordsTile, coordsPixel); // Retrieves the coordinates that Wplace displays for this region

          const spanElements = document.querySelectorAll('span'); // Retrieves all span elements

          // For every span element, find the one we want (pixel numbers when canvas clicked)
          for (const element of spanElements) {
            // We use the pixel numbers to find this element because it is the only identifiable piece of information, assuming the website can load in non-Engligh languages.

            const elementTextTrimmed = element.textContent.trim(); // Stores the text of the span element, without leading or trailing spaces

            // If the text content of the element includes both coordinates seperatly (avoids failure when the comma seperator changes due to localization)
            if (elementTextTrimmed.includes(displayTP[0]) && elementTextTrimmed.includes(displayTP[1])) {

              let displayCoords = document.querySelector('#bm-display-coords'); // Find the additional pixel coords span
              const displayCoordsStyle = 'display: flex; flex-wrap: wrap; gap: 0 1ch; font-size: small;';

              // If we could not find the addition coord span, we make it
              if (!displayCoords) {
                displayCoords = document.createElement('span');
                displayCoords.id = 'bm-display-coords';
                displayCoords.style = displayCoordsStyle;

                const ourSibling = element.closest(
                  'div.flex[class^="mt-"]:has(div[class*="md"][class*="hidden"]), div.flex[class*=" mt-"]:has(div[class*="md"][class*="hidden"])'
                )

                // Adds the display coordinate flexbox container to the pixel info menu
                ourSibling.insertAdjacentElement('afterend', displayCoords);
              } else {
                // Else, we delete the current contents of the display coords
                displayCoords.innerHTML = '';
              }

              // All 4 coordinate labels, IDs, and values
              const coordsLabel = ['Tl X:', 'Tl Y:', 'Px X:', 'Px Y:'];
              const coordsID = ['bm-tile-x', 'bm-tile-y', 'bm-pixel-x', 'bm-pixel-y'];
              const coordsCombined = [...coordsTile, ...coordsPixel];

              const coordsTileContainer = document.createElement('span');
              const coordsPixelContainer = document.createElement('span');
              coordsTileContainer.style = displayCoordsStyle;
              coordsPixelContainer.style = displayCoordsStyle;

              // For each of the 4 coordinates...
              for (const [coordIndex, coordValue] of coordsCombined.entries()) {

                const coordElement = document.createElement('span'); // Creates a `<span>` element

                coordElement.id = coordsID[coordIndex]; // Applys the ID to the coord element

                // Outputs something like "Tl X: 483"
                coordElement.textContent = `${coordsLabel[coordIndex] ?? '??:'} ${coordValue}`;
                // Or if the amount of labels is less than the provided values, it outputs something like "??: 483" instead of failing

                // Adds the children to their containers (or fallback)
                if (coordIndex <= 1) {
                  coordsTileContainer.appendChild(coordElement);
                } else if (coordIndex <= 3) {
                  coordsPixelContainer.appendChild(coordElement);
                } else {
                  displayCoords.appendChild(coordElement); // Adds the span coordinate as a child for the flexbox container
                }
              }

              // Adds the containers to the display coordinate span
              displayCoords.appendChild(coordsTileContainer);
              displayCoords.appendChild(coordsPixelContainer);
            }
          }
          break;
      }
    });

    // Triggers whenever something needs Blue Marble to do something.
    // These events need responses.
    document.addEventListener('BM_REQUEST_STREAM', async (event) => {

      const data = event.detail; // The message body

      // If the message body does not exist, return early
      // If the message was NOT intended for Blue Marble, or everyone, then return early
      if (!data || !(data['source']?.includes('blue-marble') || data['source']?.includes('*'))) {return;}

      // Return early if the message was not meant for this event listener
      if (!data['endpoint'] || !data['blobID'] || !data['blobData']) {return;}

      // Trims endpoint to the second to last non-number, non-null directory.
      // E.g. "wplace.live/api/pixel/0/0?payload" -> "pixel"
      // E.g. "wplace.live/api/files/s0/tiles/0/0/0.png" -> "tiles"
      const endpointText = data['endpoint']?.split('?')[0].split('/').filter(s => s && isNaN(Number(s))).filter(s => s && !s.includes('.')).pop();

      console.debug(`%c${this.name}%c: Received REQUEST message about "%c${endpointText}%c"`, consoleCSS.BLUE, consoleCSS.RESET, consoleCSS.MAGENTA, consoleCSS.RESET);

      // Each case is something that Blue Marble can use from the fetch.
      // For instance, if the fetch was for "me", we can update the overlay stats
      switch (endpointText) {
        
        case 'tile':
        case 'tiles':

          // Retrieves the coordinates from the API endpoint name, and the URL payload
          let tileCoordsTile = data['endpoint'].split('/');
          tileCoordsTile = [parseInt(tileCoordsTile[tileCoordsTile.length - 2]), parseInt(tileCoordsTile[tileCoordsTile.length - 1].replace('.png', ''))];
          
          const blobUUID = data['blobID']; // Retrieves the UUID of the blob for this specific network request
          const blobData = data['blobData']; // Retrieves the blob of the tile
          const eventResponseUUID = data['eventNameUUID']; // Retrieves the name/UUID of the event we need to post a message as, for our response
          
          const timer = Date.now();

          // Attempts to draw templates on the tile, then return the modified tile image in a response
          try {

            // Draws the templates on the tile blob
            const templateBlob = await this.templateManager.drawTemplateOnTile(blobData, tileCoordsTile);
            console.debug(`%c${this.name}%c: Finished drawing templates on tile blob (%c${blobUUID}%c) in %c${(Date.now() - timer) / 1000}%c seconds!`, consoleCSS.BLUE, consoleCSS.RESET, consoleCSS.CYAN, consoleCSS.RESET, consoleCSS.CYAN, consoleCSS.RESET);

            // Sends a message on the window, which contains the processed tile blob.
            // This is more of a "yeet" since there is no established connection with...
            // ...the intended receiver, nor do we know if anyone will see it at all.
            document.dispatchEvent(new CustomEvent(eventResponseUUID, {
              detail: {
                source: 'blue-marble',
                blobID: blobUUID,
                blobData: templateBlob,
                blink: data['blink']
              }
            }));
            return;
          } catch (exception) {
            console.warn(`%c${this.name}%c: An error occured while modifying tile blob (%c${blobUUID}%c)! Returning original blob. Error: `, consoleCSS.BLUE, consoleCSS.RESET, consoleCSS.CYAN, consoleCSS.RESET, exception);
          }
          document.dispatchEvent(new CustomEvent(eventResponseUUID, {
            detail: {
              source: 'blue-marble',
              blobID: blobUUID,
              blobData: blobData,
              blink: data['blink']
            }
          }));
          break;
      }
    });
  }

  // Sends a heartbeat to the telemetry server
  async sendHeartbeat(version) {

    console.info(`%c${this.name}%c: Sending heartbeat to telemetry server...`, consoleCSS.BLUE, consoleCSS.RESET);

    let userSettings = await GM.getValue('bmUserSettings', '{}');
    userSettings = JSON.parse(userSettings);

    if (!userSettings || !userSettings.telemetry || !userSettings.uuid) {
      console.info(`Telemetry is disabled, because %c${!userSettings ? 'userSettings' : !userSettings.telemetry ? 'userSettings.telemetry' : 'userSettings.uuid'}%c is "%c${!userSettings ? typeof userSettings : !userSettings.telemetry ? userSettings.telemetry : userSettings.uuid}%c"! Heartbeat will not be sent.`, consoleCSS.BLUE, consoleCSS.RESET, consoleCSS.MAGENTA, consoleCSS.RESET, consoleCSS.CYAN, consoleCSS.RESET);
      return; // If telemetry is disabled, do not send heartbeat
    }

    // Obtains information about the user's computer
    const ua = navigator.userAgent;
    let browser = await this.getBrowserFromUA(ua);
    let os = this.getOS(ua);

    // Don't await. We are throwing data into the void, and we don't expect anything in return.
    GM.xmlhttpRequest({
      method: 'POST',
      url: 'https://telemetry.thebluecorner.net/heartbeat',
      headers: {
        'Content-Type': 'application/json'
      },
      data: JSON.stringify({
        uuid: userSettings.uuid,
        version: version,
        browser: browser,
        os: os,
      }),
      onload: (response) => {
        if (response.status !== 200) {
          consoleError(`%c${this.name}%c: Failed to send heartbeat! Response: `, consoleCSS.BLUE, consoleCSS.RESET, response.statusText);
        }
      },
      onerror: (error) => {
        consoleError(`%c${this.name}%c: Error sending heartbeat! Error: `, consoleCSS.BLUE, consoleCSS.RESET, error);
      }
    });
  }

  async getBrowserFromUA(ua = navigator.userAgent) {
    ua = ua || "";

    // Opera
    if (ua.includes("OPR/") || ua.includes("Opera")) return "Opera";

    // Edge (Chromium-based uses "Edg/")
    if (ua.includes("Edg/")) return "Edge";

    // Vivaldi
    if (ua.includes("Vivaldi")) return "Vivaldi";

    // Yandex
    if (ua.includes("YaBrowser")) return "Yandex";

    // Kiwi (not guaranteed, but typically shows "Kiwi")
    if (ua.includes("Kiwi")) return "Kiwi";

    // Samsung's default internet browser
    if (ua.includes("SamsungBrowser")) return "Samsung Internet";

    // Brave (will probably not work, but I'm including it anyways)
    if (navigator.brave && typeof navigator.brave.isBrave === "function") {
      if (await navigator.brave.isBrave()) return "Brave";
    }
    // If it does not work, "Chrome" is reported instead

    // Firefox
    if (ua.includes("Firefox/")) return "Firefox";

    // Chrome (catch-all for Chromium browsers)
    if (ua.includes("Chrome/")) return "Chrome";

    // Safari (must be after Chrome check)
    if (ua.includes("Safari/")) return "Safari";

    // Fallback
    return 'Unknown';
  }

  getOS(ua = navigator.userAgent) {
    ua = ua || "";

    // Windows
    if (/Windows NT 10\.0/i.test(ua)) return "Windows 10"; // Also Windows 11
    if (/Windows NT 6\.3/i.test(ua)) return "Windows 8.1";
    if (/Windows NT 6\.2/i.test(ua)) return "Windows 8";
    if (/Windows NT 6\.1/i.test(ua)) return "Windows 7";
    if (/Windows NT 6\.0/i.test(ua)) return "Windows Vista";
    if (/Windows NT 5\.1|Windows XP/i.test(ua)) return "Windows XP";

    // ChromeOS
    if (/CrOS/i.test(ua)) return "ChromeOS"; // Also reports as Linux (because it is), so this must be returned before the Linux check

    // MacOS
    if (/Mac OS X 10[_\.]15/i.test(ua)) return "macOS Catalina"; // For privacy reasons, most browsers report this version
    if (/Mac OS X 10[_\.]14/i.test(ua)) return "macOS Mojave";
    if (/Mac OS X 10[_\.]13/i.test(ua)) return "macOS High Sierra";
    if (/Mac OS X 10[_\.]12/i.test(ua)) return "macOS Sierra";
    if (/Mac OS X 10[_\.]11/i.test(ua)) return "OS X El Capitan";
    if (/Mac OS X 10[_\.]10/i.test(ua)) return "OS X Yosemite";
    if (/Mac OS X 1[5-9][_\.]/i.test(ua)) return "macOS Sequoia or newer";
    if (/Mac OS X 14[_\.]/i.test(ua)) return "macOS Sonoma";
    if (/Mac OS X 13[_\.]/i.test(ua)) return "macOS Ventura";
    if (/Mac OS X 12[_\.]/i.test(ua)) return "macOS Monterey";
    if (/Mac OS X 11[_\.]/i.test(ua)) return "macOS Big Sur";
    if (/Mac OS X 10[_\.]/i.test(ua)) return "macOS";

    // Mobiles
    if (/Android/i.test(ua)) return "Android";
    if (/iPhone|iPad|iPod/i.test(ua)) return "iOS";

    // FOSS
    if (/Linux/i.test(ua)) return "Linux";

    return "Unknown"; // Fallback
  }
}
