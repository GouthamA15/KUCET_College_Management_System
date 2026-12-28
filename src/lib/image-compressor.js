/**
 * Compresses an image file in the browser using the HTML5 Canvas API.
 * Reduces the size of large uploads (e.g. from mobile phones) to save storage costs.
 * 
 * @param {File} file - The original image file
 * @param {number} maxWidth - Maximum width of the compressed image
 * @param {number} maxHeight - Maximum height of the compressed image
 * @param {number} quality - Compression quality (0 to 1, where 1 is highest)
 * @returns {Promise<File>} - A promise that resolves to the compressed File object
 */
export async function compressImage(file, maxWidth = 1200, maxHeight = 1200, quality = 0.6) {
    if (!file || !file.type.startsWith('image/')) {
        return file; // Return original if not an image
    }

    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        
        reader.onload = (event) => {
            const img = new Image();
            img.src = event.target.result;
            
            img.onload = () => {
                let width = img.width;
                let height = img.height;

                // Calculate the new dimensions while maintaining aspect ratio
                if (width > maxWidth || height > maxHeight) {
                    const ratio = Math.min(maxWidth / width, maxHeight / height);
                    width = Math.round(width * ratio);
                    height = Math.round(height * ratio);
                }

                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;

                const ctx = canvas.getContext('2d');
                
                // Draw the image onto the canvas with new dimensions
                ctx.drawImage(img, 0, 0, width, height);
                
                // Convert to webp to save space, fallback to jpeg if webp isn't supported
                const outputType = 'image/webp';
                
                canvas.toBlob((blob) => {
                    if (!blob) {
                        return reject(new Error('Canvas to Blob conversion failed'));
                    }
                    
                    // Keep the original name but change extension
                    const newFileName = file.name.replace(/\.[^/.]+$/, "") + ".webp";
                    const compressedFile = new File([blob], newFileName, {
                        type: outputType,
                        lastModified: Date.now(),
                    });
                    
                    resolve(compressedFile);
                }, outputType, quality);
            };
            
            img.onerror = (error) => reject(error);
        };
        
        reader.onerror = (error) => reject(error);
    });
}

/**
 * Rotates an image data URL by the specified angle (in degrees, typically 90 or -90)
 * in the browser using HTML5 Canvas. Returns a new WebP/JPEG data URL.
 *
 * @param {string} dataUrl - Source image data URI
 * @param {number} degrees - Rotation angle in degrees (default 90)
 * @param {number} quality - Output quality (0 to 1)
 * @returns {Promise<string>} - Rotated image data URL
 */
export async function rotateImageDataUrl(dataUrl, degrees = 90, quality = 0.85) {
    if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
        throw new Error('Invalid image data URL for rotation.');
    }

    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
            const radians = (degrees * Math.PI) / 180;
            const sin = Math.abs(Math.sin(radians));
            const cos = Math.abs(Math.cos(radians));
            const newWidth = Math.round(img.width * cos + img.height * sin);
            const newHeight = Math.round(img.width * sin + img.height * cos);

            const canvas = document.createElement('canvas');
            canvas.width = newWidth;
            canvas.height = newHeight;

            const ctx = canvas.getContext('2d');
            ctx.translate(newWidth / 2, newHeight / 2);
            ctx.rotate(radians);
            ctx.drawImage(img, -img.width / 2, -img.height / 2);

            const rotated = canvas.toDataURL('image/webp', quality);
            resolve(rotated);
        };
        img.onerror = (err) => reject(err);
        img.src = dataUrl;
    });
}

/**
 * Fast client-side clutter removal, dominant-bounds trimming, optional PCA
 * auto-rotation (90° vertical fix + gentle deskew), and tight padded auto-crop
 * for transparent RGBA signature ImageData.
 */
function postProcessSignaturePreviewCanvas(canvas, disableAutoRotate = false) {
    const w = canvas.width;
    const h = canvas.height;
    const ctx = canvas.getContext('2d');
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    const total = w * h;

    // 0. Color-aware ruled notebook line suppression BEFORE CCA
    //    Pass 1: Tilt-invariant column-coverage detector for pink/magenta/red ruled lines
    let clutterRemoved = false;
    const colPink = new Int32Array(w);
    const pinkMask = new Uint8Array(total);
    let totalPink = 0;
    for (let y = 0; y < h; y++) {
        const ro = y * w;
        for (let x = 0; x < w; x++) {
            const idx = ro + x;
            const o = idx * 4;
            if (d[o + 3] < 16) continue;
            const r = d[o], g = d[o + 1], b = d[o + 2];
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;
            const maxC = Math.max(r, g, b);
            const minC = Math.min(r, g, b);
            const sat = (maxC - minC) / Math.max(1, maxC);
            if (lum >= 85 && r - g >= 35 && r - b >= 12 && sat >= 0.25) {
                pinkMask[idx] = 1;
                colPink[x]++;
                totalPink++;
            }
        }
    }
    let pinkCols = 0;
    const nzCols = [];
    for (let x = 0; x < w; x++) {
        if (colPink[x] > 0) { pinkCols++; nzCols.push(colPink[x]); }
    }
    if (pinkCols / w >= 0.55 && nzCols.length > 0) {
        nzCols.sort((a, b) => a - b);
        const medThick = nzCols[nzCols.length >> 1];
        if (medThick <= 14) {
            for (let i = 0; i < total; i++) {
                if (!pinkMask[i]) continue;
                const o = i * 4;
                d[o] = 0; d[o + 1] = 0; d[o + 2] = 0; d[o + 3] = 0;
                clutterRemoved = true;
            }
            for (let y = 0; y < h; y++) {
                const ro = y * w;
                for (let x = 0; x < w; x++) {
                    const idx = ro + x;
                    if (pinkMask[idx]) continue;
                    const o = idx * 4;
                    if (d[o + 3] < 16) continue;
                    const r = d[o], g = d[o + 1], b = d[o + 2];
                    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
                    const maxC = Math.max(r, g, b);
                    const minC = Math.min(r, g, b);
                    const sat = (maxC - minC) / Math.max(1, maxC);
                    if (lum < 95 || b - r >= 12 || r - g < 20 || r - b < 6 || sat < 0.16) continue;
                    let adj = false;
                    for (let dy = -1; dy <= 1 && !adj; dy++) {
                        const ny = y + dy;
                        if (ny < 0 || ny >= h) continue;
                        const nro = ny * w;
                        for (let dx = -1; dx <= 1; dx++) {
                            if (dx === 0 && dy === 0) continue;
                            const nx = x + dx;
                            if (nx < 0 || nx >= w) continue;
                            if (pinkMask[nro + nx]) { adj = true; break; }
                        }
                    }
                    if (adj) {
                        d[o] = 0; d[o + 1] = 0; d[o + 2] = 0; d[o + 3] = 0;
                        clutterRemoved = true;
                    }
                }
            }
        }
    }

    //    Pass 2: Horizontal ruled-line band detector (gray/cyan/residual pink)
    const rowOpaque = new Int32Array(h);
    for (let y = 0; y < h; y++) {
        const ro = y * w;
        let cnt = 0;
        for (let x = 0; x < w; x++) if (d[(ro + x) * 4 + 3] >= 16) cnt++;
        rowOpaque[y] = cnt;
    }
    const minRowPx = w * 0.75;
    let ryScan = 0;
    while (ryScan < h) {
        if (rowOpaque[ryScan] < minRowPx) { ryScan++; continue; }
        const y0 = ryScan;
        while (ryScan < h && rowOpaque[ryScan] >= minRowPx) ryScan++;
        const y1 = ryScan - 1;
        if (y1 - y0 + 1 > 16) continue;
        const rs = [], gs = [], bs = [];
        for (let ry = y0; ry <= y1; ry++) {
            const ro = ry * w;
            for (let x = 0; x < w; x++) {
                const o = (ro + x) * 4;
                if (d[o + 3] < 16) continue;
                const r = d[o], g = d[o + 1], b = d[o + 2];
                const lum = 0.299 * r + 0.587 * g + 0.114 * b;
                if (lum >= 85 || (r - g >= 18 && r >= b)) { rs.push(r); gs.push(g); bs.push(b); }
            }
        }
        if (rs.length < w * 0.25) continue;
        rs.sort((a, b) => a - b); gs.sort((a, b) => a - b); bs.sort((a, b) => a - b);
        const mid = rs.length >> 1;
        const medR = rs[mid], medG = gs[mid], medB = bs[mid];
        const medLum = 0.299 * medR + 0.587 * medG + 0.114 * medB;
        const isPink = medR - medG >= 18 && medR >= medB;
        const isLight = !isPink && medLum >= 115;
        if (!isPink && !isLight) continue;
        for (let ry = Math.max(0, y0 - 1); ry <= Math.min(h - 1, y1 + 1); ry++) {
            const ro = ry * w;
            for (let x = 0; x < w; x++) {
                const o = (ro + x) * 4;
                if (d[o + 3] < 16) continue;
                const r = d[o], g = d[o + 1], b = d[o + 2];
                const lum = 0.299 * r + 0.587 * g + 0.114 * b;
                const distL = Math.hypot(r - medR, g - medG, b - medB);
                const match = isPink
                    ? (r - g >= 14 && r >= b - 8) || (distL <= 45 && lum >= medLum - 28)
                    : distL <= 38 && lum >= medLum - 22;
                if (match) {
                    d[o] = 0; d[o + 1] = 0; d[o + 2] = 0; d[o + 3] = 0;
                    clutterRemoved = true;
                }
            }
        }
    }

    // 1. Low-threshold 8-connected CCA (alpha >= 16) with ink-core validation + L-frame rejection
    const labels = new Int32Array(total);
    const queue = new Int32Array(total);
    const components = [];
    const edgeMargin = 10;
    let nextLabel = 1;

    for (let start = 0; start < total; start++) {
        if (labels[start] !== 0 || d[start * 4 + 3] < 16) continue;
        const label = nextLabel++;
        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        labels[start] = label;

        let area = 0, sumAlpha = 0, maxAlpha = 0, solidPixels = 0;
        let minX = w, maxX = -1, minY = h, maxY = -1, sumX = 0, sumY = 0, sumR = 0, sumB = 0;
        let tT = false, tB = false, tL = false, tR = false;

        while (head < tail) {
            const idx = queue[head++];
            const y = (idx / w) | 0;
            const x = idx - y * w;
            const o = idx * 4;
            const a = d[o + 3];
            area++;
            sumAlpha += a;
            if (a > maxAlpha) maxAlpha = a;
            if (a >= 160) solidPixels++;
            sumX += x;
            sumY += y;
            sumR += d[o];
            sumB += d[o + 2];
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            if (y < edgeMargin) tT = true;
            if (y >= h - edgeMargin) tB = true;
            if (x < edgeMargin) tL = true;
            if (x >= w - edgeMargin) tR = true;

            for (let dy = -1; dy <= 1; dy++) {
                const ny = y + dy;
                if (ny < 0 || ny >= h) continue;
                const rowOff = ny * w;
                for (let dx = -1; dx <= 1; dx++) {
                    if (dx === 0 && dy === 0) continue;
                    const nx = x + dx;
                    if (nx < 0 || nx >= w) continue;
                    const nIdx = rowOff + nx;
                    if (labels[nIdx] === 0 && d[nIdx * 4 + 3] >= 16) {
                        labels[nIdx] = label;
                        queue[tail++] = nIdx;
                    }
                }
            }
        }

        const bboxW = maxX - minX + 1;
        const bboxH = maxY - minY + 1;
        components.push({
            label, area, meanAlpha: sumAlpha / area, maxAlpha, solidPixels, solidRatio: solidPixels / area,
            minX, maxX, minY, maxY, bboxW, bboxH,
            cx: sumX / area, cy: sumY / area, avgR: sumR / area, avgB: sumB / area,
            fillRatio: area / Math.max(1, bboxW * bboxH),
            tT, tB, tL, tR, touchesEdge: tT || tB || tL || tR,
        });
    }

    const darkCore = components.filter((c) => c.solidPixels >= 20 && c.maxAlpha >= 180);
    let cMinX = 0, cMaxX = w - 1, cMinY = 0, cMaxY = h - 1;
    if (darkCore.length > 0) {
        cMinX = w; cMaxX = -1; cMinY = h; cMaxY = -1;
        for (const s of darkCore) {
            if (s.minX < cMinX) cMinX = s.minX;
            if (s.maxX > cMaxX) cMaxX = s.maxX;
            if (s.minY < cMinY) cMinY = s.minY;
            if (s.maxY > cMaxY) cMaxY = s.maxY;
        }
    }
    const faintDetach = Math.max(26, Math.round(Math.max(20, cMaxY - cMinY + 1) * 0.35));
    const distToCore = (c) => Math.hypot(
        Math.max(0, cMinX - c.maxX, c.minX - cMaxX),
        Math.max(0, cMinY - c.maxY, c.minY - cMaxY)
    );

    const removeLabels = new Set();
    for (const c of components) {
        const isHairline =
            (c.bboxW > w * 0.40 && c.bboxH <= 26 && c.area / c.bboxW < 10) ||
            (c.bboxH > h * 0.40 && c.bboxW <= 26 && c.area / c.bboxH < 10);
        if (isHairline) { removeLabels.add(c.label); continue; }

        // Paper-grain despeckling: drop isolated 1-8 px specks (maxAlpha < 190) far (> 4 px) from real strokes
        if (darkCore.length > 0 && c.area <= 8 && c.maxAlpha < 190 && distToCore(c) > 4) {
            removeLabels.add(c.label); continue;
        }

        // Top/bottom faint paper-edge shadow lines separated by >= 20 px from main handwriting
        const aspect = c.bboxW / Math.max(1, c.bboxH);
        if (darkCore.length > 0 && c.bboxW >= w * 0.30 && aspect >= 5 && (c.meanAlpha < 160 || c.solidRatio < 0.35)) {
            if (Math.max(0, cMinY - c.maxY, c.minY - cMaxY) >= 20) {
                removeLabels.add(c.label); continue;
            }
        }

        // Faint/embossed rule: drop only if faint everywhere (maxAlpha < 130) AND detached from main band
        if (c.maxAlpha < 130 && (darkCore.length === 0 || distToCore(c) > faintDetach)) {
            removeLabels.add(c.label); continue;
        }

        const isLongBar =
            c.touchesEdge &&
            ((aspect >= 7 && c.bboxW >= w * 0.40) ||
                (aspect <= 1 / 7 && c.bboxH >= h * 0.40));
        const isLargeSpan = c.bboxW >= w * 0.45 || c.bboxH >= h * 0.45;
        let isLFrame = false;
        if (isLargeSpan && (c.touchesEdge || (c.bboxW >= w * 0.45 && c.bboxH >= h * 0.35 && c.fillRatio < 0.15))) {
            const rowH = new Int32Array(c.bboxH);
            const colH = new Int32Array(c.bboxW);
            for (let ry = c.minY; ry <= c.maxY; ry++) {
                const ro = ry * w;
                for (let rx = c.minX; rx <= c.maxX; rx++) {
                    if (labels[ro + rx] === c.label) { rowH[ry - c.minY]++; colH[rx - c.minX]++; }
                }
            }
            const winH = Math.max(4, Math.round(c.bboxH * 0.12));
            const winW = Math.max(4, Math.round(c.bboxW * 0.12));
            let bR = 0, cR = 0;
            for (let i = 0; i < c.bboxH; i++) { cR += rowH[i]; if (i >= winH) cR -= rowH[i - winH]; if (cR > bR) bR = cR; }
            let bC = 0, cC = 0;
            for (let i = 0; i < c.bboxW; i++) { cC += colH[i]; if (i >= winW) cC -= colH[i - winW]; if (cC > bC) bC = cC; }
            const hasThinBand = bR > c.area * 0.55 || bC > c.area * 0.55;
            const isHollow = c.bboxW >= w * 0.45 && c.bboxH >= h * 0.35 && c.fillRatio < 0.15 && hasThinBand;
            if (isHollow || (c.touchesEdge && hasThinBand)) isLFrame = true;
        }
        if (isLongBar || isLFrame) { removeLabels.add(c.label); continue; }

        if (!c.touchesEdge) continue;
        // 1c. Corner triangle / table / cloth wedge
        if ((c.tT || c.tB) && (c.tL || c.tR) && (c.fillRatio >= 0.30 || Math.min(c.bboxW, c.bboxH) >= 14)) {
            removeLabels.add(c.label); continue;
        }
        // 1d. Interior or edge-touching full-width/full-height horizon band
        if ((c.tL && c.tR) || (c.bboxW >= w * 0.65 && (c.tL || c.tR))) {
            let thick = c.fillRatio >= 0.25;
            if (!thick) {
                const cc = [];
                for (let rx = c.minX; rx <= c.maxX; rx++) {
                    let cnt = 0;
                    for (let ry = c.minY; ry <= c.maxY; ry++) if (labels[ry * w + rx] === c.label) cnt++;
                    if (cnt > 0) cc.push(cnt);
                }
                if (cc.length > 0) { cc.sort((a, b) => a - b); if (cc[cc.length >> 1] >= 18) thick = true; }
            }
            if (thick) { removeLabels.add(c.label); continue; }
        }
        if ((c.tT && c.tB) || (c.bboxH >= h * 0.65 && (c.tT || c.tB))) {
            let thick = c.fillRatio >= 0.25;
            if (!thick) {
                const rc = [];
                for (let ry = c.minY; ry <= c.maxY; ry++) {
                    const ro = ry * w; let cnt = 0;
                    for (let rx = c.minX; rx <= c.maxX; rx++) if (labels[ro + rx] === c.label) cnt++;
                    if (cnt > 0) rc.push(cnt);
                }
                if (rc.length > 0) { rc.sort((a, b) => a - b); if (rc[rc.length >> 1] >= 18) thick = true; }
            }
            if (thick) { removeLabels.add(c.label); continue; }
        }
        const isSpanH = c.tL && c.tR && (c.cy < h * 0.30 || c.cy > h * 0.70);
        const isSpanV = c.tT && c.tB && (c.cx < w * 0.30 || c.cx > w * 0.70);
        const isEdgeH = (c.tT || c.tB) && c.bboxW > w * 0.35 && (c.cy < h * 0.25 || c.cy > h * 0.75);
        const isEdgeV = (c.tL || c.tR) && c.bboxH > h * 0.35 && (c.cx < w * 0.25 || c.cx > w * 0.75);
        const isBlock = (c.fillRatio > 0.42 && Math.min(c.bboxW, c.bboxH) >= 14) || (c.fillRatio > 0.55 && c.area > total * 0.004);
        if (isSpanH || isSpanV || isEdgeH || isEdgeV || isBlock) {
            removeLabels.add(c.label);
        }
    }

    // Strip hollow/patterned border-touching background objects whenever interior handwriting exists
    const preRem = components.filter((c) => !removeLabels.has(c.label));
    for (const c of preRem) {
        if (!c.touchesEdge) continue;
        const sameEdge = (o) => (c.tT && o.tT) || (c.tB && o.tB) || (c.tL && o.tL) || (c.tR && o.tR);
        const interior = preRem.filter((o) => o.label !== c.label && !sameEdge(o));
        const intSolid = interior.reduce((s, o) => s + o.solidPixels, 0);
        if (intSolid < 200) continue;
        let minGap = Infinity;
        for (const o of interior) {
            const dG = Math.hypot(Math.max(0, o.minX - c.maxX, c.minX - o.maxX), Math.max(0, o.minY - c.maxY, c.minY - o.maxY));
            if (dG < minGap) minGap = dG;
        }
        if (minGap >= 12 || c.avgR - c.avgB >= 22 || (c.bboxW >= w * 0.20 && c.bboxH >= h * 0.12)) {
            removeLabels.add(c.label);
        }
    }

    // Remove far-flung small specks & stray isolated components
    const nonRemoved = components.filter((c) => !removeLabels.has(c.label));
    const substantial = nonRemoved.filter((c) => c.solidPixels >= 20);
    if (substantial.length > 0) {
        const core = substantial.filter((c) => c.solidPixels >= 60);
        const anchors = core.length > 0 ? core : substantial;
        let mMinX = w, mMaxX = -1, mMinY = h, mMaxY = -1;
        for (const s of anchors) {
            if (s.minX < mMinX) mMinX = s.minX;
            if (s.maxX > mMaxX) mMaxX = s.maxX;
            if (s.minY < mMinY) mMinY = s.minY;
            if (s.maxY > mMaxY) mMaxY = s.maxY;
        }
        const maxDotDist = Math.max(24, Math.round((mMaxY - mMinY + 1) * 0.42));
        for (const c of nonRemoved) {
            if (c.solidPixels < 20) {
                const dx = Math.max(0, mMinX - c.cx, c.cx - mMaxX);
                const dy = Math.max(0, mMinY - c.cy, c.cy - mMaxY);
                if (Math.hypot(dx, dy) > maxDotDist) removeLabels.add(c.label);
            }
        }
    }

    // Build 2px dilated surviving mask & zero out everything outside it
    const surviving = new Uint8Array(total);
    if (removeLabels.size < components.length) {
        for (let i = 0; i < total; i++) {
            const lbl = labels[i];
            if (lbl === 0) continue;
            if (removeLabels.has(lbl)) clutterRemoved = true;
            else surviving[i] = 1;
        }
        const dilated = new Uint8Array(total);
        for (let y = 0; y < h; y++) {
            const ro = y * w;
            for (let x = 0; x < w; x++) {
                if (!surviving[ro + x]) continue;
                const y0 = Math.max(0, y - 2), y1 = Math.min(h - 1, y + 2);
                const x0 = Math.max(0, x - 2), x1 = Math.min(w - 1, x + 2);
                for (let ny = y0; ny <= y1; ny++) {
                    const nro = ny * w;
                    for (let nx = x0; nx <= x1; nx++) dilated[nro + nx] = 1;
                }
            }
        }
        for (let i = 0; i < total; i++) {
            if (!dilated[i] && d[i * 4 + 3] > 0) {
                d[i * 4] = 0;
                d[i * 4 + 1] = 0;
                d[i * 4 + 2] = 0;
                d[i * 4 + 3] = 0;
            }
        }
    }
    ctx.putImageData(imgData, 0, 0);

    // 1b. Spatial cluster isolation BEFORE PCA moments (kills detached corner/table blotches)
    const isolateDominantCluster = (cnv) => {
        const cw = cnv.width;
        const ch = cnv.height;
        const cctx = cnv.getContext('2d');
        const cImg = cctx.getImageData(0, 0, cw, ch);
        const cd = cImg.data;
        const cTotal = cw * ch;
        const cLabels = new Int32Array(cTotal);
        const cQueue = new Int32Array(cTotal);
        const cComps = [];
        let cNext = 1;
        for (let start = 0; start < cTotal; start++) {
            if (cLabels[start] !== 0 || cd[start * 4 + 3] < 16) continue;
            const lbl = cNext++;
            let head = 0, tail = 0;
            cQueue[tail++] = start;
            cLabels[start] = lbl;
            let area = 0, solid = 0, highInk = 0, mx = cw, Mx = -1, my = ch, My = -1;
            while (head < tail) {
                const idx = cQueue[head++];
                const y = (idx / cw) | 0;
                const x = idx - y * cw;
                const a = cd[idx * 4 + 3];
                area++;
                if (a >= 160) solid++;
                if (a >= 215) highInk++;
                if (x < mx) mx = x; if (x > Mx) Mx = x;
                if (y < my) my = y; if (y > My) My = y;
                for (let dy = -1; dy <= 1; dy++) {
                    const ny = y + dy;
                    if (ny < 0 || ny >= ch) continue;
                    const ro = ny * cw;
                    for (let dx = -1; dx <= 1; dx++) {
                        if (dx === 0 && dy === 0) continue;
                        const nx = x + dx;
                        if (nx < 0 || nx >= cw) continue;
                        const ni = ro + nx;
                        if (cLabels[ni] === 0 && cd[ni * 4 + 3] >= 16) {
                            cLabels[ni] = lbl;
                            cQueue[tail++] = ni;
                        }
                    }
                }
            }
            const bboxW = Mx - mx + 1, bboxH = My - my + 1;
            cComps.push({
                label: lbl, area, solidPixels: solid, highInkPixels: highInk, minX: mx, maxX: Mx, minY: my, maxY: My,
                bboxW, bboxH, fillRatio: area / Math.max(1, bboxW * bboxH),
            });
        }
        if (cComps.length <= 1) return false;
        const substH = cComps.filter((c) => c.solidPixels >= 20).map((c) => c.bboxH).sort((a, b) => a - b);
        const medianH = substH.length > 0 ? substH[Math.floor(substH.length / 2)] : 24;
        const clusterGap = Math.max(
            45,
            Math.min(Math.round(0.12 * Math.min(cw, ch)), Math.max(45, Math.round(1.2 * medianH)))
        );
        const secondaryGap = Math.max(90, Math.round(0.22 * Math.min(cw, ch)));
        const dist = (a, b) => Math.hypot(
            Math.max(0, a.minX - b.maxX, b.minX - a.maxX),
            Math.max(0, a.minY - b.maxY, b.minY - a.maxY)
        );
        const cn = cComps.length;
        const parent = Int32Array.from({ length: cn }, (_, i) => i);
        const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
        const horizMergeGap = Math.max(55, Math.round(medianH * 2.2));
        for (let i = 0; i < cn; i++) {
            for (let j = i + 1; j < cn; j++) {
                const a = cComps[i], b = cComps[j];
                const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
                const vOverlap = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
                const sameLine = vOverlap > 0 || Math.abs((a.minY + a.maxY) * 0.5 - (b.minY + b.maxY) * 0.5) <= medianH * 0.65;
                if (dist(a, b) <= clusterGap || (sameLine && dx <= horizMergeGap)) {
                    const ra = find(i), rb = find(j);
                    if (ra !== rb) parent[rb] = ra;
                }
            }
        }
        const map = new Map();
        let totSol = 0;
        for (let i = 0; i < cn; i++) {
            const r = find(i);
            if (!map.has(r)) map.set(r, { solidSum: 0, items: [], minX: cw, maxX: -1, minY: ch, maxY: -1 });
            const cl = map.get(r);
            const c = cComps[i];
            cl.solidSum += c.solidPixels; cl.highInkSum = (cl.highInkSum || 0) + c.highInkPixels; cl.areaSum = (cl.areaSum || 0) + c.area; totSol += c.solidPixels;
            cl.items.push(c);
            if (c.minX < cl.minX) cl.minX = c.minX; if (c.maxX > cl.maxX) cl.maxX = c.maxX;
            if (c.minY < cl.minY) cl.minY = c.minY; if (c.maxY > cl.maxY) cl.maxY = c.maxY;
        }
        const sorted = Array.from(map.values()).map((cl) => {
            const bw = Math.max(1, cl.maxX - cl.minX + 1), bh = Math.max(1, cl.maxY - cl.minY + 1);
            const sr = cl.solidSum / Math.max(1, cl.areaSum || 1);
            const fr = (cl.areaSum || 0) / (bw * bh);
            return { ...cl, solidRatio: sr, isCrisp: sr >= 0.30 && fr < 0.35, isBlob: sr < 0.25 || fr > 0.45 };
        }).sort((a, b) => {
            if (a.isCrisp && b.isBlob && a.solidSum >= b.solidSum * 0.15) return -1;
            if (b.isCrisp && a.isBlob && b.solidSum >= a.solidSum * 0.15) return 1;
            return b.solidSum - a.solidSum;
        });
        if (sorted.length <= 1 || totSol === 0) return false;
        const dom = sorted[0];
        const domH = Math.max(20, dom.maxY - dom.minY + 1);
        const keep = new Set(dom.items.map((c) => c.label));
        let kMinX = dom.minX, kMaxX = dom.maxX, kMinY = dom.minY, kMaxY = dom.maxY;
        for (let i = 1; i < sorted.length; i++) {
            const cl = sorted[i];
            const dCl = dist(cl, dom);
            const vGap = Math.max(0, dom.minY - cl.maxY, cl.minY - dom.maxY);
            const verticallyAligned = vGap <= domH * 0.5;
            const isLowContrastDetached = cl.solidRatio < 0.25 || (cl.highInkSum || 0) / Math.max(1, cl.areaSum || 1) < 0.15;
            if (verticallyAligned && !isLowContrastDetached && ((cl.solidSum >= dom.solidSum * 0.2 && dCl <= secondaryGap) || (cl.solidSum >= totSol * 0.15 && dCl <= secondaryGap * 1.4))) {
                for (const c of cl.items) {
                    if (!(c.fillRatio > 0.42 && Math.min(c.bboxW, c.bboxH) >= 14)) {
                        keep.add(c.label);
                        if (c.minX < kMinX) kMinX = c.minX; if (c.maxX > kMaxX) kMaxX = c.maxX;
                        if (c.minY < kMinY) kMinY = c.minY; if (c.maxY > kMaxY) kMaxY = c.maxY;
                    }
                }
            }
        }
        const kPadY = Math.round((kMaxY - kMinY + 1) * 0.25);
        for (let i = 1; i < sorted.length; i++) {
            const cl = sorted[i];
            if (cl.items.length === 1 && !keep.has(cl.items[0].label) && cl.items[0].area <= 450 &&
                cl.items[0].minX >= kMinX - kPadY && cl.items[0].maxX <= kMaxX + kPadY &&
                cl.items[0].minY >= kMinY - kPadY && cl.items[0].maxY <= kMaxY + kPadY) {
                keep.add(cl.items[0].label);
            }
        }
        if (keep.size === cn || keep.size === 0) return false;
        const surv = new Uint8Array(cTotal);
        for (let i = 0; i < cTotal; i++) if (cLabels[i] !== 0 && keep.has(cLabels[i])) surv[i] = 1;
        const dil = new Uint8Array(cTotal);
        for (let y = 0; y < ch; y++) {
            const ro = y * cw;
            for (let x = 0; x < cw; x++) {
                if (!surv[ro + x]) continue;
                for (let ny = Math.max(0, y - 2); ny <= Math.min(ch - 1, y + 2); ny++) {
                    const nro = ny * cw;
                    for (let nx = Math.max(0, x - 2); nx <= Math.min(cw - 1, x + 2); nx++) dil[nro + nx] = 1;
                }
            }
        }
        for (let i = 0; i < cTotal; i++) {
            if (!dil[i] && cd[i * 4 + 3] > 0) {
                cd[i * 4] = 0; cd[i * 4 + 1] = 0; cd[i * 4 + 2] = 0; cd[i * 4 + 3] = 0;
            }
        }
        cctx.putImageData(cImg, 0, 0);
        return true;
    };

    if (isolateDominantCluster(canvas)) clutterRemoved = true;

    // 2. PCA moments on clean dominant-cluster solid ink pixels ONLY (alpha >= 140)
    const moments = (cnv) => {
        const cd = cnv.getContext('2d').getImageData(0, 0, cnv.width, cnv.height).data;
        let cnt = 0, sx = 0, sy = 0, minX = cnv.width, maxX = -1, minY = cnv.height, maxY = -1;
        for (let y = 0; y < cnv.height; y++) {
            for (let x = 0; x < cnv.width; x++) {
                if (cd[(y * cnv.width + x) * 4 + 3] >= 180) {
                    cnt++; sx += x; sy += y;
                    if (x < minX) minX = x; if (x > maxX) maxX = x;
                    if (y < minY) minY = y; if (y > maxY) maxY = y;
                }
            }
        }
        if (cnt === 0) return { cnt: 0, sigW: 0, sigH: 0, thetaDeg: 0, elongation: 1 };
        const cx = sx / cnt, cy = sy / cnt;
        let mu20 = 0, mu02 = 0, mu11 = 0;
        for (let y = minY; y <= maxY; y++) {
            const dy = y - cy;
            for (let x = minX; x <= maxX; x++) {
                if (cd[(y * cnv.width + x) * 4 + 3] >= 180) {
                    const dx = x - cx;
                    mu20 += dx * dx; mu02 += dy * dy; mu11 += dx * dy;
                }
            }
        }
        const thetaDeg = (0.5 * Math.atan2(2 * mu11, mu20 - mu02) * 180) / Math.PI;
        const diff = mu20 - mu02;
        const root = Math.sqrt(diff * diff + 4 * mu11 * mu11);
        const l1 = 0.5 * (mu20 + mu02 + root);
        const l2 = 0.5 * (mu20 + mu02 - root);
        return { cnt, sigW: maxX - minX + 1, sigH: maxY - minY + 1, thetaDeg, elongation: l1 / Math.max(l2, 1e-6) };
    };

    const rotateCanvas = (src, deg) => {
        const rad = (deg * Math.PI) / 180;
        const sin = Math.abs(Math.sin(rad)), cos = Math.abs(Math.cos(rad));
        const nw = Math.max(1, Math.round(src.width * cos + src.height * sin));
        const nh = Math.max(1, Math.round(src.width * sin + src.height * cos));
        const out = document.createElement('canvas');
        out.width = nw; out.height = nh;
        const octx = out.getContext('2d');
        octx.translate(nw / 2, nh / 2);
        octx.rotate(rad);
        octx.drawImage(src, -src.width / 2, -src.height / 2);
        return out;
    };

    let work = canvas;
    let rotated = false;
    if (!disableAutoRotate) {
        let m = moments(work);
        if (m.cnt > 0 && m.sigH > m.sigW && Math.abs(m.thetaDeg) >= 70 && m.elongation >= 2.0) {
            work = rotateCanvas(work, -90);
            rotated = true;
            isolateDominantCluster(work);
            m = moments(work);
        }
        if (m.cnt > 0 && m.elongation >= 2.5 && Math.abs(m.thetaDeg) >= 2.5 && Math.abs(m.thetaDeg) <= 25) {
            const candidate = rotateCanvas(work, -m.thetaDeg);
            const after = moments(candidate);
            if (Math.abs(after.thetaDeg) < Math.abs(m.thetaDeg)) {
                work = candidate;
                rotated = true;
            }
        }
    }

    // 3. Post-rotation stray-mark & fold-hairline cleanup (signature is now horizontal)
    const ww = work.width;
    const wh = work.height;
    const wctx = work.getContext('2d');
    const wImg = wctx.getImageData(0, 0, ww, wh);
    const wd = wImg.data;
    const wTotal = ww * wh;

    const pLabels = new Int32Array(wTotal);
    const pQueue = new Int32Array(wTotal);
    const pComps = [];
    let pNext = 1;

    for (let start = 0; start < wTotal; start++) {
        if (pLabels[start] !== 0 || wd[start * 4 + 3] < 16) continue;
        const lbl = pNext++;
        let head = 0, tail = 0;
        pQueue[tail++] = start;
        pLabels[start] = lbl;
        let area = 0, sumA = 0, maxA = 0, solid = 0;
        let mx = ww, Mx = -1, my = wh, My = -1;
        while (head < tail) {
            const idx = pQueue[head++];
            const y = (idx / ww) | 0;
            const x = idx - y * ww;
            const a = wd[idx * 4 + 3];
            area++; sumA += a;
            if (a > maxA) maxA = a;
            if (a >= 180) solid++;
            if (x < mx) mx = x; if (x > Mx) Mx = x;
            if (y < my) my = y; if (y > My) My = y;
            for (let dy = -1; dy <= 1; dy++) {
                const ny = y + dy;
                if (ny < 0 || ny >= wh) continue;
                const ro = ny * ww;
                for (let dx = -1; dx <= 1; dx++) {
                    if (dx === 0 && dy === 0) continue;
                    const nx = x + dx;
                    if (nx < 0 || nx >= ww) continue;
                    const ni = ro + nx;
                    if (pLabels[ni] === 0 && wd[ni * 4 + 3] >= 16) {
                        pLabels[ni] = lbl;
                        pQueue[tail++] = ni;
                    }
                }
            }
        }
        pComps.push({ label: lbl, area, maxAlpha: maxA, meanAlpha: sumA / area, solidPixels: solid, minX: mx, maxX: Mx, minY: my, maxY: My });
    }

    const strong = pComps.filter(
        (c) => c.solidPixels / c.area >= 0.15 && (c.solidPixels >= 12 || (c.solidPixels >= 6 && c.meanAlpha >= 140))
    );
    if (strong.length > 0) {
        const totalSolid = strong.reduce((s, c) => s + c.solidPixels, 0);
        const byY = [...strong].sort((a, b) => a.minY - b.minY);
        const clusters = [];
        for (const c of byY) {
            const last = clusters[clusters.length - 1];
            if (last && c.minY <= last.maxY + 12) {
                last.maxY = Math.max(last.maxY, c.maxY);
                last.solidSum += c.solidPixels;
                last.items.push(c);
            } else {
                clusters.push({ minY: c.minY, maxY: c.maxY, solidSum: c.solidPixels, items: [c] });
            }
        }
        let dominant = clusters[0];
        for (const cl of clusters) if (cl.solidSum > dominant.solidSum) dominant = cl;
        const bandH = Math.max(20, dominant.maxY - dominant.minY + 1);
        const vPad = Math.max(18, Math.round(bandH * 0.35));
        const yMinA = dominant.minY - vPad;
        const yMaxA = dominant.maxY + vPad;
        const maxDotD = bandH * 0.55;
        const maxHGap = Math.max(40, Math.round(bandH * 1.2));
        const domStrong = dominant.items;

        const minDist = (c) => {
            let best = Infinity;
            for (const s of domStrong) {
                const d = Math.hypot(Math.max(0, s.minX - c.maxX, c.minX - s.maxX), Math.max(0, s.minY - c.maxY, c.minY - s.maxY));
                if (d < best) best = d;
            }
            return best;
        };
        const minHGap = (c) => {
            let best = Infinity;
            for (const s of domStrong) {
                if (s.label === c.label) continue;
                const dx = Math.max(0, s.minX - c.maxX, c.minX - s.maxX);
                if (dx < best) best = dx;
            }
            return best;
        };

        const pRemove = new Set();
        for (const c of pComps) {
            if (c.solidPixels < 6 || c.solidPixels / c.area < 0.15) {
                const isDot = c.maxAlpha >= 175 && c.area <= 450;
                if (!isDot || minDist(c) > maxDotD) { pRemove.add(c.label); continue; }
            }
            const outBand = c.maxY < yMinA || c.minY > yMaxA;
            if (outBand && c.solidPixels < totalSolid * 0.15) { pRemove.add(c.label); continue; }
            if (c.solidPixels < totalSolid * 0.05 && minHGap(c) > maxHGap) pRemove.add(c.label);
        }

        if (pRemove.size > 0 && pRemove.size < pComps.length) {
            const pSurv = new Uint8Array(wTotal);
            for (let i = 0; i < wTotal; i++) {
                if (pLabels[i] !== 0 && !pRemove.has(pLabels[i])) pSurv[i] = 1;
            }
            const pDil = new Uint8Array(wTotal);
            for (let y = 0; y < wh; y++) {
                const ro = y * ww;
                for (let x = 0; x < ww; x++) {
                    if (!pSurv[ro + x]) continue;
                    for (let ny = Math.max(0, y - 2); ny <= Math.min(wh - 1, y + 2); ny++) {
                        const nro = ny * ww;
                        for (let nx = Math.max(0, x - 2); nx <= Math.min(ww - 1, x + 2); nx++) pDil[nro + nx] = 1;
                    }
                }
            }
            for (let i = 0; i < wTotal; i++) {
                if (!pDil[i] && wd[i * 4 + 3] > 0) {
                    wd[i * 4] = 0; wd[i * 4 + 1] = 0; wd[i * 4 + 2] = 0; wd[i * 4 + 3] = 0;
                }
            }
            wctx.putImageData(wImg, 0, 0);
            clutterRemoved = true;
        }
    }

    // 4. Tight crop + EXACT symmetric centering (signature dead-center)
    let bMinX = ww, bMaxX = -1, bMinY = wh, bMaxY = -1;
    for (let y = 0; y < wh; y++) {
        for (let x = 0; x < ww; x++) {
            if (wd[(y * ww + x) * 4 + 3] >= 24) {
                if (x < bMinX) bMinX = x; if (x > bMaxX) bMaxX = x;
                if (y < bMinY) bMinY = y; if (y > bMaxY) bMaxY = y;
            }
        }
    }

    if (bMaxX >= bMinX && bMaxY >= bMinY) {
        const sigW = bMaxX - bMinX + 1;
        const sigH = bMaxY - bMinY + 1;
        const padX = Math.max(20, Math.round(sigH * 0.18));
        const padY = Math.max(20, Math.round(sigH * 0.18));
        const centered = document.createElement('canvas');
        centered.width = sigW + 2 * padX;
        centered.height = sigH + 2 * padY;
        centered.getContext('2d').drawImage(work, bMinX, bMinY, sigW, sigH, padX, padY, sigW, sigH);
        return { dataUrl: centered.toDataURL('image/png'), adjusted: clutterRemoved || rotated || (sigW * sigH) < (w * h * 0.72) };
    }

    return { dataUrl: work.toDataURL('image/png'), adjusted: clutterRemoved || rotated };
}

/**
 * Generates an instant client-side transparent PNG preview of a student signature
 * using an ink-free per-tile 88th-percentile RGB paper illumination estimator,
 * clutter removal, optional PCA auto-rotation (90° + deskew), and tight padded crop.
 *
 * Advisory UI preview only — StudentMediaValidationService remains strictly authoritative on upload.
 *
 * @param {string} dataUrl - Source signature image data URI
 * @param {number|Object} [optionsOrWidth=800] - Options `{ maxPreviewWidth, disableAutoRotate }` or maxPreviewWidth
 * @returns {Promise<string>} - Transparent PNG data URL (image/png)
 */
export async function extractTransparentSignaturePreview(dataUrl, optionsOrWidth = 800) {
    if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
        throw new Error('Invalid image data URL for signature preview.');
    }

    const maxPreviewWidth = typeof optionsOrWidth === 'number' ? optionsOrWidth : (optionsOrWidth?.maxPreviewWidth || 800);
    const disableAutoRotate = typeof optionsOrWidth === 'object' && Boolean(optionsOrWidth?.disableAutoRotate);

    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
            const scale = img.width > maxPreviewWidth ? maxPreviewWidth / img.width : 1;
            const w = Math.max(1, Math.round(img.width * scale));
            const h = Math.max(1, Math.round(img.height * scale));

            // 1. Draw image flattened onto white background
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);

            // 2. Ink-free per-tile 88th-percentile RGB paper illumination estimator
            //    (prevents thick strokes & junctions from contaminating the background)
            const srcData = ctx.getImageData(0, 0, w, h);
            const d = srcData.data;

            const tileSize = 28;
            const cols = Math.max(1, Math.ceil(w / tileSize));
            const rows = Math.max(1, Math.ceil(h / tileSize));
            const tileCount = cols * rows;
            const tileR = new Uint8Array(tileCount);
            const tileG = new Uint8Array(tileCount);
            const tileB = new Uint8Array(tileCount);
            const tileLuma = new Float32Array(tileCount);
            const histR = new Uint32Array(256);
            const histG = new Uint32Array(256);
            const histB = new Uint32Array(256);

            const pctFromHist = (hist, total, pct) => {
                const target = total * pct;
                let acc = 0;
                for (let v = 0; v < 256; v++) {
                    acc += hist[v];
                    if (acc >= target) return v;
                }
                return 255;
            };

            for (let ty = 0; ty < rows; ty++) {
                const y0 = ty * tileSize;
                const y1 = Math.min(h, y0 + tileSize);
                for (let tx = 0; tx < cols; tx++) {
                    const x0 = tx * tileSize;
                    const x1 = Math.min(w, x0 + tileSize);
                    histR.fill(0);
                    histG.fill(0);
                    histB.fill(0);
                    let count = 0;

                    for (let y = y0; y < y1; y++) {
                        let p = (y * w + x0) * 4;
                        for (let x = x0; x < x1; x++) {
                            histR[d[p]]++;
                            histG[d[p + 1]]++;
                            histB[d[p + 2]]++;
                            p += 4;
                            count++;
                        }
                    }

                    const tIdx = ty * cols + tx;
                    const r = pctFromHist(histR, count, 0.88);
                    const g = pctFromHist(histG, count, 0.88);
                    const bl = pctFromHist(histB, count, 0.88);
                    tileR[tIdx] = r;
                    tileG[tIdx] = g;
                    tileB[tIdx] = bl;
                    tileLuma[tIdx] = 0.299 * r + 0.587 * g + 0.114 * bl;
                }
            }

            // Repair any rare tile dominated by ink using valid neighbor average
            const sortedLuma = Array.from(tileLuma).sort((a, b) => a - b);
            const medianLuma = sortedLuma[Math.floor(sortedLuma.length / 2)] || 255;
            const minValid = medianLuma - 30;

            const smallCanvas = document.createElement('canvas');
            smallCanvas.width = cols;
            smallCanvas.height = rows;
            const smallCtx = smallCanvas.getContext('2d');
            const gridImg = smallCtx.createImageData(cols, rows);
            const gd = gridImg.data;

            for (let ty = 0; ty < rows; ty++) {
                for (let tx = 0; tx < cols; tx++) {
                    const tIdx = ty * cols + tx;
                    let r = tileR[tIdx];
                    let g = tileG[tIdx];
                    let bl = tileB[tIdx];

                    if (tileCount > 1 && tileLuma[tIdx] < minValid) {
                        let sR = 0, sG = 0, sB = 0, n = 0;
                        for (let dy = -1; dy <= 1; dy++) {
                            const ny = ty + dy;
                            if (ny < 0 || ny >= rows) continue;
                            for (let dx = -1; dx <= 1; dx++) {
                                const nx = tx + dx;
                                if (nx < 0 || nx >= cols || (dx === 0 && dy === 0)) continue;
                                const nIdx = ny * cols + nx;
                                if (tileLuma[nIdx] >= minValid) {
                                    sR += tileR[nIdx];
                                    sG += tileG[nIdx];
                                    sB += tileB[nIdx];
                                    n++;
                                }
                            }
                        }
                        if (n > 0) {
                            r = Math.round(sR / n);
                            g = Math.round(sG / n);
                            bl = Math.round(sB / n);
                        }
                    }

                    gd[tIdx * 4] = r;
                    gd[tIdx * 4 + 1] = g;
                    gd[tIdx * 4 + 2] = bl;
                    gd[tIdx * 4 + 3] = 255;
                }
            }
            smallCtx.putImageData(gridImg, 0, 0);

            const bgCanvas = document.createElement('canvas');
            bgCanvas.width = w;
            bgCanvas.height = h;
            const bgCtx = bgCanvas.getContext('2d');
            bgCtx.imageSmoothingEnabled = true;
            bgCtx.drawImage(smallCanvas, 0, 0, w, h);

            const b = bgCtx.getImageData(0, 0, w, h).data;

            const softBg = 18;
            const fullInk = 42;
            const span = fullInk - softBg;

            for (let i = 0; i < d.length; i += 4) {
                const r = d[i], g = d[i + 1], bl = d[i + 2];
                const bgR = b[i], bgG = b[i + 1], bgB = b[i + 2];
                const lum = 0.299 * r + 0.587 * g + 0.114 * bl;
                const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
                const dR = Math.max(0, bgR - r);
                const dG = Math.max(0, bgG - g);
                const dB = Math.max(0, bgB - bl);
                const lumaDrop = Math.max(0, bgLum - lum);
                const inkStrength = Math.max(lumaDrop, dR, dG, dB);

                let alpha = 0;
                if (inkStrength >= fullInk) {
                    alpha = 255;
                } else if (inkStrength > softBg) {
                    const n = (inkStrength - softBg) / span;
                    alpha = Math.round(255 * n * n * (3 - 2 * n));
                }

                if (alpha === 0) {
                    d[i] = 0;
                    d[i + 1] = 0;
                    d[i + 2] = 0;
                    d[i + 3] = 0;
                } else if (alpha === 255) {
                    d[i + 3] = 255;
                } else {
                    const f = Math.max(0.45, alpha / 255);
                    d[i] = Math.max(0, Math.min(255, Math.round((r - bgR * (1 - f)) / f)));
                    d[i + 1] = Math.max(0, Math.min(255, Math.round((g - bgG * (1 - f)) / f)));
                    d[i + 2] = Math.max(0, Math.min(255, Math.round((bl - bgB * (1 - f)) / f)));
                    d[i + 3] = alpha;
                }
            }

            ctx.putImageData(srcData, 0, 0);
            const processed = postProcessSignaturePreviewCanvas(canvas, disableAutoRotate);
            resolve(processed.dataUrl);
        };
        img.onerror = (err) => reject(err);
        img.src = dataUrl;
    });
}

/**
 * CSS inline style for a subtle checkerboard grid representing image transparency.
 */
export const TRANSPARENCY_CHECKERBOARD_STYLE = Object.freeze({
    backgroundImage:
        'linear-gradient(45deg, #e2e8f0 25%, transparent 25%), ' +
        'linear-gradient(-45deg, #e2e8f0 25%, transparent 25%), ' +
        'linear-gradient(45deg, transparent 75%, #e2e8f0 75%), ' +
        'linear-gradient(-45deg, transparent 75%, #e2e8f0 75%)',
    backgroundSize: '14px 14px',
    backgroundPosition: '0 0, 0 7px, 7px -7px, -7px 0',
    backgroundColor: '#f8fafc',
});
