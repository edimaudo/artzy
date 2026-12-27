function dimensionsInches(artwork) {
  const dimensions = artwork?.dimensions;
  if (!dimensions || !Number.isFinite(dimensions.width) || !Number.isFinite(dimensions.height) || dimensions.width <= 0 || dimensions.height <= 0) return null;
  const unit = String(dimensions.unit || 'in').toLowerCase();
  const factors = {in:1,inch:1,inches:1,cm:1/2.54,centimetre:1/2.54,centimetres:1/2.54,centimeter:1/2.54,centimeters:1/2.54,mm:1/25.4,ft:12,feet:12};
  const factor = factors[unit];
  if (!Number.isFinite(factor)) return null;
  return {width:dimensions.width * factor, height:dimensions.height * factor};
}

/**
 * Calculate artwork positions as percentages of the rendered wall container.
 * The shared scale is calculated in pixels per physical inch, then converted
 * independently to horizontal and vertical percentages. This preserves the
 * artwork's true width-to-height ratio even when the wall container is not
 * square or its responsive dimensions change.
 */
export function calculateRoomLayout(artworks, wallWidthFt = 12, wallHeightFt = 8, stageWidth = 600, stageHeight = 400, savedPositions = {}) {
  if (!Array.isArray(artworks) || !artworks.length) return [];
  if (!Number.isFinite(wallWidthFt) || wallWidthFt < 3 || wallWidthFt > 40) throw new RangeError('Wall width must be between 3 and 40 feet.');
  if (!Number.isFinite(wallHeightFt) || wallHeightFt < 2 || wallHeightFt > 20) throw new RangeError('Wall height must be between 2 and 20 feet.');
  if (!Number.isFinite(stageWidth) || stageWidth <= 0 || !Number.isFinite(stageHeight) || stageHeight <= 0) throw new RangeError('Room preview dimensions must be positive.');
  if (artworks.length > 5) throw new RangeError('A room preview can contain no more than five artworks.');

  const sizes = artworks.map((artwork) => dimensionsInches(artwork) || {width:24,height:24,estimated:true});
  const gapIn = 4;
  const totalWidthIn = sizes.reduce((sum, size) => sum + size.width, 0) + gapIn * Math.max(0, sizes.length - 1);
  const maxHeightIn = Math.max(...sizes.map((size) => size.height));
  const wallWidthIn = wallWidthFt * 12;
  const wallHeightIn = wallHeightFt * 12;
  const pixelsPerInch = Math.min(
    0.86 * stageWidth / wallWidthIn,
    0.72 * stageHeight / wallHeightIn,
    0.84 * stageWidth / totalWidthIn,
    0.62 * stageHeight / maxHeightIn
  );
  const gapPercent = gapIn * pixelsPerInch / stageWidth * 100;
  let leftPercent = (100 - totalWidthIn * pixelsPerInch / stageWidth * 100) / 2;

  return artworks.map((artwork, index) => {
    const size = sizes[index];
    const widthPercent = size.width * pixelsPerInch / stageWidth * 100;
    const heightPercent = size.height * pixelsPerInch / stageHeight * 100;
    const fallbackTop = Math.max(3, 34 - heightPercent / 2);
    const saved = savedPositions && typeof savedPositions === 'object' ? savedPositions[artwork.id] : null;
    const proposedLeft = Number.isFinite(saved?.x) ? saved.x : leftPercent;
    const proposedTop = Number.isFinite(saved?.y) ? saved.y : fallbackTop;
    const position = {
      id:artwork.id,
      leftPercent:Math.min(100 - widthPercent, Math.max(0, proposedLeft)),
      topPercent:Math.min(100 - heightPercent, Math.max(0, proposedTop)),
      widthPercent,
      heightPercent,
      dimensionsInches:{width:size.width,height:size.height},
      estimated:size.estimated === true
    };
    leftPercent += widthPercent + gapPercent;
    return position;
  });
}

/** Move an artwork by a physical distance, independent of wall or viewport size. */
export function moveRoomArtwork(position, direction, stepInches = 2.5, wallWidthFt = 12, wallHeightFt = 8) {
  if (!position || !Number.isFinite(position.leftPercent) || !Number.isFinite(position.topPercent)
    || !Number.isFinite(position.widthPercent) || !Number.isFinite(position.heightPercent)) {
    throw new TypeError('A valid room artwork position is required.');
  }
  if (!['left','right','up','down'].includes(direction)) throw new TypeError('Unsupported room movement direction.');
  if (!Number.isFinite(stepInches) || stepInches <= 0 || stepInches > 24) throw new RangeError('Movement step must be greater than 0 and no more than 24 inches.');
  if (!Number.isFinite(wallWidthFt) || wallWidthFt < 3 || wallWidthFt > 40
    || !Number.isFinite(wallHeightFt) || wallHeightFt < 2 || wallHeightFt > 20) {
    throw new RangeError('Valid wall dimensions are required to move artwork.');
  }
  const horizontalStep = stepInches / (wallWidthFt * 12) * 100;
  const verticalStep = stepInches / (wallHeightFt * 12) * 100;
  const next = {...position};
  if (direction === 'left') next.leftPercent -= horizontalStep;
  if (direction === 'right') next.leftPercent += horizontalStep;
  if (direction === 'up') next.topPercent -= verticalStep;
  if (direction === 'down') next.topPercent += verticalStep;
  next.leftPercent = Math.min(100 - next.widthPercent, Math.max(0, next.leftPercent));
  next.topPercent = Math.min(100 - next.heightPercent, Math.max(0, next.topPercent));
  return next;
}

/** Return pairs of frames whose physical rectangles overlap on the wall. */
export function detectRoomLayoutCollisions(layout, wallWidthFt = 12, wallHeightFt = 8) {
  if (!Array.isArray(layout)) throw new TypeError('Room layout must be an array.');
  if (!Number.isFinite(wallWidthFt) || wallWidthFt <= 0 || !Number.isFinite(wallHeightFt) || wallHeightFt <= 0) {
    throw new RangeError('Valid wall dimensions are required.');
  }
  const wallWidthIn = wallWidthFt * 12;
  const wallHeightIn = wallHeightFt * 12;
  const rectangles = layout.map((item) => ({
    id:item.id,
    left:item.leftPercent / 100 * wallWidthIn,
    top:item.topPercent / 100 * wallHeightIn,
    right:(item.leftPercent + item.widthPercent) / 100 * wallWidthIn,
    bottom:(item.topPercent + item.heightPercent) / 100 * wallHeightIn
  }));
  const collisions = [];
  for (let i = 0; i < rectangles.length; i += 1) {
    for (let j = i + 1; j < rectangles.length; j += 1) {
      const a = rectangles[i], b = rectangles[j];
      const overlapX = Math.min(a.right,b.right) - Math.max(a.left,b.left);
      const overlapY = Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top);
      if (overlapX > 0.01 && overlapY > 0.01) collisions.push({firstId:a.id,secondId:b.id,overlapWidthIn:overlapX,overlapHeightIn:overlapY});
    }
  }
  return collisions;
}
