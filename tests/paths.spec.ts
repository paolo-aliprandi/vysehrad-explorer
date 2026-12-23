import { expect, test } from '@playwright/test';

test('renders coherent paving at Charles IV, the rotunda street and ramparts, preserves the park and keeps raids playable', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page
    .getByRole('button', { name: 'Enter Vyšehrad' })
    .click({ trial: true });
  await page.getByRole('button', { name: /Adventure Mode/ }).click();
  await page.getByRole('button', { name: 'Enter Vyšehrad' }).click();
  const cdp = await page.context().newCDPSession(page);
  const { result: proto } = await cdp.send('Runtime.evaluate', {
    expression:
      "import(performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/src/world/engine.ts').name).then(m => m.World.prototype)",
    awaitPromise: true,
  });
  if (!proto.objectId) throw new Error('Missing world prototype.');
  const { objects } = await cdp.send('Runtime.queryObjects', {
    prototypeObjectId: proto.objectId,
  });
  if (!objects.objectId) throw new Error('Missing world instance.');
  const objectId = objects.objectId;
  const inspect = async (body: string) => {
    const result = await cdp.send('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: `async function(){const w=this.find(w=>!w.disposed);${body}}`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails)
      throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  await expect
    .poll(() =>
      inspect('return w.adventureModels.enemies.filter(e=>e.visible).length;'),
    )
    .toBe(24);
  // One merged mesh per surface OpenStreetMap records keeps draw calls low.
  expect(
    await inspect(
      'return w.scene.getObjectByName("Paving").children.map(m=>m.name).sort();',
    ),
  ).toEqual([
    'Paving: asphalt',
    'Paving: cobble',
    'Paving: gravel',
    'Paving: metal',
    'Paving: sett',
    'Paving: slab',
    'Paving: wood',
  ]);
  expect(
    await inspect(`
    return {
      antialias:w.renderer.getContext().getContextAttributes().antialias,
      shadows:w.renderer.shadowMap.enabled,
      interiors:[!!w.interior,!!w.casemates,!!w.artillery,Object.keys(w.chapels).length],
    };
  `),
  ).toEqual({
    antialias: true,
    shadows: true,
    interiors: [false, false, false, 0],
  });
  const sanatorium = await inspect(`
    const {riversideSanatorium:site}=await import('/src/world/riverside-sanatorium.ts');
    const g=await import('/src/world/geo.ts');
    w.scene.updateMatrixWorld(true);
    const meshes=w.scene.children.filter(mesh=>mesh.isMesh&&!mesh.isInstancedMesh);
    const cast=(point,direction,far=80)=>{
      w.raycaster.set(w.position.clone().set(...point).multiplyScalar(1.5),w.position.clone().set(...direction));
      w.raycaster.far=far*1.5;
      const hit=w.raycaster.intersectObjects(meshes,false)[0];
      return {color:hit?.object.material.color.getHexString(),height:hit?.point.y/1.5};
    };
    const down=point=>cast([point[0],80,point[1]],[0,-1,0]);
    const window=site.windows.find(window=>window.point[0]<-140&&window.normal[1]>.9);
    const annex=g.buildings.find(building=>building.id===494921183);
    return {
      roofs:[[-150,240],[-125,240],[-100,245],[-78,280],[-58,284],[-30,292]].map(down),
      cupolas:site.cupolas.map(c=>down([c.point[0]+c.radius*.6,c.point[1]])),
      courtyards:[[-100,230],[-100,265]].map(down),
      window:cast([window.point[0]+window.normal[0]*2+window.normal[1]*.25,site.ground+6.9,window.point[1]+window.normal[1]*2-window.normal[0]*.25],[-window.normal[0],0,-window.normal[1]],3),
      annex:down(g.center(annex.points)),
      annexTop:g.foundation(annex)+12.4,
      eaves:site.eaves,
    };
  `);
  for (const roof of sanatorium.roofs) expect(roof.color).toBe('934a39');
  for (const cupola of sanatorium.cupolas) {
    expect(cupola.color).toBe('77a58e');
    expect(cupola.height).toBeGreaterThan(sanatorium.eaves + 5);
  }
  for (const courtyard of sanatorium.courtyards)
    expect(['934a39', '77a58e']).not.toContain(courtyard.color);
  expect(sanatorium.window.color).toBe('4e656d');
  // The roof covering lies 3 cm above the wall tops.
  expect(sanatorium.annex.height).toBeCloseTo(sanatorium.annexTop + 0.03, 2);
  const photoFixes = await inspect(`
    const g=await import('/src/world/geo.ts'),site=g.gardenHeraldry,lab=g.cemeteryLabyrinth;
    w.scene.updateMatrixWorld(true);
    const meshes=[...w.scene.children.filter(mesh=>mesh.isMesh&&!mesh.isInstancedMesh),...w.scene.getObjectByName('Paving').children];
    const cast=(point,direction,far=15)=>{
      w.raycaster.set(w.position.clone().set(...point).multiplyScalar(1.5),w.position.clone().set(...direction));
      w.raycaster.far=far*1.5;
      const hit=w.raycaster.intersectObjects(meshes,false)[0];
      return {color:hit?.object.material.color.getHexString(),height:hit?.point.y/1.5};
    };
    const down=point=>cast([point[0],g.elevation(...point)+5,point[1]],[0,-1,0]);
    const street=g.paths.find(path=>path.id===494921190),point=street.points[1].map((p,i)=>(p+street.points[2][i])/2);
    const {leopoldSidewalks,leopoldInteriorPaving,cathedralPaving}=await import('/src/world/reference-details.ts');
    const soil=w.blockers.filter(mesh=>mesh.name==='Terrain'||mesh.name==='Terrain rock');
    const soilAt=point=>{
      w.raycaster.set(w.position.clone().set(point[0]*1.5,120,point[1]*1.5),w.position.clone().set(0,-1,0));w.raycaster.far=100;
      return w.raycaster.intersectObjects(soil,false)[0]?.point.y/1.5;
    };
    const mosaic=w.scene.children.filter(mesh=>mesh.isMesh&&!mesh.isInstancedMesh&&mesh.material===w.surfaceMaterials.get('mosaic','#d0ccbd'));
    const mosaicAt=point=>{
      w.raycaster.set(w.position.clone().set(point[0]*1.5,120,point[1]*1.5),w.position.clone().set(0,-1,0));w.raycaster.far=100;
      const hit=w.raycaster.intersectObjects(mosaic,false)[0];
      return {color:hit?.object.material.color.getHexString(),height:hit?.point.y/1.5};
    };
    const interior=leopoldInteriorPaving.sidewalks.flatMap(side=>side.curb.filter((_point,index)=>index%8===4).flatMap(point=>{
      const projection=g.projectRoute(point,side.feature.points),dx=point[0]-projection.point[0],dz=point[1]-projection.point[1],distance=Math.hypot(dx,dz);
      const probe=[point[0]+dx/distance*.85,point[1]+dz/distance*.85];
      if(!side.polygons.some(polygon=>g.inside(probe,polygon[0])&&!polygon.slice(1).some(hole=>g.inside(probe,hole))))return [];
      const ground=g.featureElevation(side.feature,probe);
      return [{point:probe,hit:cast([probe[0],80,probe[1]],[0,-1,0],50),ground:soilAt(probe),blocked:g.blocked(probe,g.standingElevation(probe,ground))}];
    }));
    const crossSections=leopoldInteriorPaving.sidewalks.flatMap(side=>side.curb.filter((_point,index)=>index%6===3).flatMap(curb=>{
      const road=g.projectRoute(curb,side.feature.points),a=side.feature.points[road.segment],b=side.feature.points[road.segment+1];
      if(Math.min(road.fraction,1-road.fraction)*Math.hypot(b[0]-a[0],b[1]-a[1])<1.5)return [];
      const sign=Math.sign((curb[0]-road.point[0])*road.normal[0]+(curb[1]-road.point[1])*road.normal[1]);
      const points=[.18,.65,1.12].map(offset=>[curb[0]+road.normal[0]*sign*offset,curb[1]+road.normal[1]*sign*offset]);
      if(points.some(point=>g.projectRoute(point,side.feature.points).segment!==road.segment||!side.polygons.some(polygon=>g.inside(point,polygon[0])&&!polygon.slice(1).some(hole=>g.inside(point,hole)))))return [];
      return [points.map(point=>({point,hit:mosaicAt(point),ground:soilAt(point)}))];
    }));
    const westernContinuation=[[60.5,96],[60.2,102],[60.7,110]].map(point=>({point,hit:cast([point[0],80,point[1]],[0,-1,0],50)}));
    const [gateA,gateB]=g.rotundaStreet.points.slice(3,5);
    const gateRelocation=[.35,.65,.85].flatMap(fraction=>{
      const road=[gateA[0]+(gateB[0]-gateA[0])*fraction,gateA[1]+(gateB[1]-gateA[1])*fraction],{normal}=g.projectRoute(road,g.rotundaStreet.points);
      return [-1,1].flatMap(side=>[6.25,6.65,7.05,side<0 ? 3.2 : 4.7].map(distance=>{
        const point=[road[0]+normal[0]*side*distance,road[1]+normal[1]*side*distance];
        return {point,color:distance>6 ? 'd0ccbd' : 'b2b5ae',hit:cast([point[0],80,point[1]],[0,-1,0],50)};
      }));
    });
    const junction=[
      ...[[69,114.6],[68.9,112],[70.7,114.6],[74.4,120.4],[76,118.2]].map(point=>({point,color:'d0ccbd'})),
      ...[[69,116.5],[71.1,121.3],[75,117.5],[75.4,117],[73.3779,120.1137],[73.2085,120.1401],[73.5907,120.1468]].map(point=>({point,color:'b2b5ae'})),
    ].map(probe=>({...probe,hit:cast([probe.point[0],80,probe.point[1]],[0,-1,0],50),ground:soilAt(probe.point),blocked:g.blocked(probe.point)}));
    const statue=g.sculptures.find(site=>site.id===1200790222),statueGround=g.elevation(...statue.point);
    const statueAt=(y,z)=>{
      const x=-1.2,a=statue.angle;
      return cast([statue.point[0]+x*Math.cos(a)+z*Math.sin(a),statueGround+1.6+y,statue.point[1]-x*Math.sin(a)+z*Math.cos(a)],[Math.cos(a),0,-Math.sin(a)],1.2);
    };
    const wenceslas={underHoof:statueAt(.3,.625),hoof:statueAt(.8,1.02),eagle:statueAt(3.88,1.44),flag:statueAt(3.8,.99)};
    const cathedralSections=cathedralPaving.sidewalks.flatMap(side=>side.curb.filter((_p,i)=>i%8===4).flatMap(curb=>{
      const road=g.projectRoute(curb,side.feature.id===g.cathedralForecourt.feature.id?g.cathedralForecourt.points:side.feature.points);
      const dx=curb[0]-road.point[0],dz=curb[1]-road.point[1],distance=Math.hypot(dx,dz);
      const points=[.18,.65,1.12].map(offset=>[curb[0]+dx/distance*offset,curb[1]+dz/distance*offset]);
      if(!points.every(point=>side.polygons.some(p=>g.inside(point,p[0])&&!p.slice(1).some(h=>g.inside(point,h)))))return [];
      return [points.map(point=>({point,hit:mosaicAt(point),ground:soilAt(point),blocked:g.blocked(point)}))];
    }));
    const cathedralCobbles=[[-240,-3],[-232,-2],[-225,-5],[-229,17],[-229,25],[-240,8]]
      .map(point=>({point,hit:cast([point[0],80,point[1]],[0,-1,0],50),ground:soilAt(point)}));
    const cathedralGreen=[[-235,-12],[-230,-16],[29.77,54.07],[-107.37,40.22]]
      .map(point=>({point,hit:mosaicAt(point)}));
    const cathedralFacades=[[-102.8149,38.7425],[-79.0654,44.2305],[-64.5655,47.6105]]
      .map(point=>({point,hit:mosaicAt(point),ground:soilAt(point)}));
    const apron=w.scene.children.filter(mesh=>mesh.isMesh&&!mesh.isInstancedMesh&&mesh.material===w.surfaceMaterials.get('mosaic','#deded6'));
    const churchApron=[-9,0,9].flatMap(u=>[1.4,4,6.8].map(v=>{
      const point=g.cathedralApron.at(u,v);
      w.raycaster.set(w.position.clone().set(point[0]*1.5,120,point[1]*1.5),w.position.clone().set(0,-1,0));w.raycaster.far=100;
      return {point,height:w.raycaster.intersectObjects(apron,false)[0]?.point.y/1.5,ground:soilAt(point),blocked:g.blocked(point)};
    }));
    const churchWedge=[[-215,-5],[-216,-5],[-217,-5],[-216,-6]].map(point=>({point,hit:cast([point[0],80,point[1]],[0,-1,0],50),ground:soilAt(point),blocked:g.blocked(point)}));
    const house=g.buildings.find(building=>building.id===365342400);
    const houseTrim=[[12,13],[15,17],[19,20]].flatMap(([a,b])=>[.1,.5].map(t=>{
      const wall=[house.points[a][0]+(house.points[b][0]-house.points[a][0])*t,house.points[a][1]+(house.points[b][1]-house.points[a][1])*t];
      const road=g.projectRoute(wall,g.cathedralForecourt.points),nx=(road.point[0]-wall[0])/road.distance,nz=(road.point[1]-wall[1])/road.distance;
      const point=[wall[0]+nx*.03,wall[1]+nz*.03],floor=mosaicAt(point);
      return {point,floor,trim:cast([wall[0]+nx,floor.height+.08,wall[1]+nz],[-nx,0,-nz],1.2)};
    }));
    const gate=g.buildings.find(feature=>feature.id===51718887),frame=g.gateFrame(gate);
    const arches=g.gateOpenings(gate).flatMap(opening=>[-1.8,0,1.8].map(z=>{
      const point=[frame.center[0]+Math.cos(frame.angle)*opening.offset+Math.sin(frame.angle)*z,frame.center[1]-Math.sin(frame.angle)*opening.offset+Math.cos(frame.angle)*z],ground=g.elevation(...point);
      return {point,ground,hit:cast([point[0],ground+1,point[1]],[0,-1,0],2)};
    }));
    const stairSurround=leopoldSidewalks.runs[0].curb.filter((point,index)=>index%8===0&&point[0]>210&&point[0]<240).flatMap(point=>{
      const projection=g.projectRoute(point,leopoldSidewalks.street.points),dx=point[0]-projection.point[0],dz=point[1]-projection.point[1],length=Math.hypot(dx,dz);
      return [5.2,7.6].flatMap(distance=>{
        const probe=[projection.point[0]+dx/length*distance,projection.point[1]+dz/length*distance];
        if(!leopoldInteriorPaving.stairStrips.some(polygon=>g.inside(probe,polygon[0])&&!polygon.slice(1).some(hole=>g.inside(probe,hole))))return [];
        return [{point:probe,hit:cast([probe[0],80,probe[1]],[0,-1,0],50),ground:g.pevnostiGrade(probe).level}];
      });
    });
    const cafe=g.cafeFrontage();
    const cafeAt=(u,v)=>[cafe.center[0]+cafe.axis[0]*u-cafe.axis[1]*v,cafe.center[1]+cafe.axis[1]*u+cafe.axis[0]*v];
    const cafeWalks=[cafeAt(-cafe.width/2-.95,0),cafeAt(cafe.width/2+.95,0),cafeAt(0,-cafe.depth/2-.95),g.spickaFrontage.at(-7,3.45),g.spickaFrontage.at(7,3.45),g.spickaFrontage.at(-7,-1.35),g.spickaFrontage.at(7,-1.35)];
    const curbPoints=leopoldSidewalks.runs.map(run=>{
      const midpoint=g.center(run.frontage.slice(0,2));
      const point=run.curb.reduce((nearest,point)=>Math.hypot(point[0]-midpoint[0],point[1]-midpoint[1])<Math.hypot(nearest[0]-midpoint[0],nearest[1]-midpoint[1])?point:nearest),road=g.projectRoute(point,street.points).point;
      const dx=road[0]-point[0],dz=road[1]-point[1],length=Math.hypot(dx,dz);
      return [point[0]+dx/length*.045,point[1]+dz/length*.045];
    });
    const sidewalks=curbPoints.map(point=>{
      const road=g.projectRoute(point,street.points).point,dx=point[0]-road[0],dz=point[1]-road[1],length=Math.hypot(dx,dz);
      const band=[point[0]+dx/length*.6,point[1]+dz/length*.6];
      return {hit:down(band),paving:g.featureElevation(street,band)+.055};
    });
    return {
      colors:Object.fromEntries([['lion','#918b79'],['shield','#a5a18e'],['curb','#a7a89d'],['plinth','#c5bba5']].map(([key,color])=>[key,w.surfaceMaterials.get('stone',color).color.getHexString()])),
      asphalt:down(lab.point),labGround:g.elevation(...lab.point),labBlocked:g.blocked(lab.point,g.elevation(...lab.point)),
      paint:down([lab.point[0],lab.point[1]+1.15]),
      lions:site.faces.map(face=>cast([face.point[0]+face.normal[0]*2,site.crest-2.25,face.point[1]+face.normal[1]*2],[-face.normal[0],0,-face.normal[1]],3)),
      shield:cast([site.shield.point[0]+Math.sin(site.shield.angle)*2,site.shield.height,site.shield.point[1]+Math.cos(site.shield.angle)*2],[-Math.sin(site.shield.angle),0,-Math.cos(site.shield.angle)],3),
      curbs:curbPoints.map(point=>({hit:down(point),paving:g.featureElevation(street,point)+.055})),
      sidewalks,
      interior,crossSections,westernContinuation,gateRelocation,junction,wenceslas,cathedralSections,cathedralCobbles,cathedralGreen,arches,stairSurround,
      vratislava:cafeWalks.map(point=>({point,hit:cast([point[0],80,point[1]],[0,-1,0],50),ground:g.elevation(...point),blocked:g.blocked(point,g.elevation(...point))})),
      extensions:leopoldSidewalks.runs.flatMap((run,index)=>run.curb.filter((point,i)=>i%4===0&&(index===0 ? point[0]>134&&point[1]>178 : point[0]>130&&point[1]>196)).flatMap(point=>{
        const road=g.projectRoute(point,leopoldSidewalks.street.points).point,dx=point[0]-road[0],dz=point[1]-road[1],length=Math.hypot(dx,dz);
        return [.25,.6].map(offset=>{
          const band=[point[0]+dx/length*offset,point[1]+dz/length*offset];
          return {point:band,hit:cast([band[0],80,band[1]],[0,-1,0],50),paving:g.pevnostiGrade(band).level+.055,blocked:g.blocked(band,g.standingElevation(band,g.pevnostiGrade(band).level))};
        });
      }).filter(probe=>!g.inside(probe.point,g.stairwellFootprint))),
      frontageRoad:curbPoints.map(point=>{
        const road=g.projectRoute(point,street.points).point,dx=road[0]-point[0],dz=road[1]-point[1],length=Math.hypot(dx,dz);
        const probe=[point[0]+dx/length*.45,point[1]+dz/length*.45];
        return {hit:down(probe),ground:g.featureElevation(street,probe)};
      }),
      pads:g.visitorFrontagePads.map(pad=>({level:pad.level,samples:pad.building.points.map(point=>g.elevation(...point))})),
      cathedralFacades,
      churchApron,churchWedge,houseTrim,
      distinctMotif:w.surfaceMaterials.get('mosaic','#d0ccbd').map!==w.surfaceMaterials.get('cobble','#b2b5ae').map,
      road:down(point),roadBlocked:g.blocked(point,g.elevation(...point))
    };
  `);
  expect(photoFixes.asphalt.color).toBe('555954');
  expect(photoFixes.asphalt.height - photoFixes.labGround).toBeCloseTo(
    0.075,
    3,
  );
  expect(photoFixes.paint.color).toBe('e8e4ce');
  expect(photoFixes.labBlocked).toBe(false);
  for (const lion of photoFixes.lions)
    expect(lion.color).toBe(photoFixes.colors.lion);
  expect(photoFixes.shield.color).toBe(photoFixes.colors.shield);
  for (const curb of photoFixes.curbs) {
    expect(curb.hit.color).toBe(photoFixes.colors.curb);
    expect(curb.hit.height - curb.paving).toBeCloseTo(0.02, 2);
  }
  expect(photoFixes.distinctMotif).toBe(true);
  expect(photoFixes.interior.length).toBeGreaterThan(20);
  for (const probe of photoFixes.interior) {
    expect.soft(probe.hit.color, JSON.stringify(probe)).toBe('d0ccbd');
    expect
      .soft(probe.hit.height - probe.ground, JSON.stringify(probe))
      .toBeCloseTo(0.075, 2);
    expect.soft(probe.blocked, JSON.stringify(probe)).toBe(false);
  }
  expect(photoFixes.crossSections.length).toBeGreaterThan(25);
  for (const section of photoFixes.crossSections) {
    const heights = section.map(
      (probe: { hit: { height: number } }) => probe.hit.height,
    );
    expect(
      Math.max(...heights) - Math.min(...heights),
      JSON.stringify(section),
    ).toBeLessThan(0.003 + 1e-5);
    for (const probe of section) {
      expect(probe.hit.color, JSON.stringify(probe)).toBe('d0ccbd');
      expect(
        probe.hit.height - probe.ground,
        JSON.stringify(probe),
      ).toBeGreaterThan(0.055);
    }
  }
  for (const probe of photoFixes.westernContinuation)
    expect(probe.hit.color, JSON.stringify(probe)).toBe('d0ccbd');
  for (const probe of photoFixes.gateRelocation)
    expect(probe.hit.color, JSON.stringify(probe)).toBe(probe.color);
  for (const probe of photoFixes.junction) {
    expect(probe.hit.color, JSON.stringify(probe)).toBe(probe.color);
    expect(
      probe.hit.height - probe.ground,
      JSON.stringify(probe),
    ).toBeGreaterThan(0.035);
    expect(probe.blocked, JSON.stringify(probe)).toBe(false);
  }
  expect(photoFixes.wenceslas.underHoof.color).toBeUndefined();
  expect(photoFixes.wenceslas.hoof.color).toBeDefined();
  expect(photoFixes.wenceslas.eagle.color).toBe('3b4540');
  expect(photoFixes.wenceslas.flag.color).toBe('dedbcd');
  expect(photoFixes.cathedralSections.length).toBeGreaterThan(50);
  for (const section of photoFixes.cathedralSections) {
    for (const probe of section) {
      expect(probe.hit.color, JSON.stringify(probe)).toBe('d0ccbd');
      expect(
        probe.hit.height - probe.ground,
        JSON.stringify(probe),
      ).toBeGreaterThan(0.055);
    }
    expect(section[1].blocked, JSON.stringify(section[1])).toBe(false);
    expect(
      Math.max(...section.map((probe) => probe.hit.height)) -
        Math.min(...section.map((probe) => probe.hit.height)),
    ).toBeLessThan(0.003 + 1e-5);
  }
  for (const probe of photoFixes.cathedralCobbles) {
    expect(probe.hit.color, JSON.stringify(probe)).toBe('b2b5ae');
    expect(probe.hit.height - probe.ground).toBeGreaterThan(0.04);
  }
  for (const probe of photoFixes.cathedralGreen)
    expect(probe.hit.color, JSON.stringify(probe)).toBeUndefined();
  for (const probe of photoFixes.cathedralFacades) {
    expect(probe.hit.color, JSON.stringify(probe)).toBe('d0ccbd');
    expect(probe.hit.height - probe.ground).toBeGreaterThan(0.055);
  }
  const apronHeights = photoFixes.churchApron.map((probe) => probe.height);
  expect(Math.max(...apronHeights) - Math.min(...apronHeights)).toBeLessThan(
    0.001,
  );
  for (const probe of photoFixes.churchApron) {
    expect(probe.height - probe.ground, JSON.stringify(probe)).toBeGreaterThan(
      0.055,
    );
    expect(probe.blocked).toBe(false);
  }
  for (const probe of photoFixes.churchWedge) {
    expect(probe.hit.color, JSON.stringify(probe)).toBe('b2b5ae');
    expect(probe.hit.height - probe.ground).toBeGreaterThan(0.04);
    expect(probe.blocked).toBe(false);
  }
  for (const probe of photoFixes.houseTrim) {
    expect(probe.floor.color, JSON.stringify(probe)).toBe('d0ccbd');
    expect(probe.trim.color, JSON.stringify(probe)).toBe(
      photoFixes.colors.plinth,
    );
  }
  for (const probe of photoFixes.arches) {
    expect(probe.hit.color, JSON.stringify(probe)).toBe('b2b5ae');
    expect(probe.hit.height - probe.ground, JSON.stringify(probe)).toBeCloseTo(
      0.055,
      2,
    );
  }
  expect(photoFixes.stairSurround.length).toBeGreaterThan(6);
  for (const probe of photoFixes.stairSurround) {
    expect.soft(probe.hit.color, JSON.stringify(probe)).toBe('d0ccbd');
    expect
      .soft(probe.hit.height - probe.ground, JSON.stringify(probe))
      .toBeCloseTo(0.075, 2);
  }
  for (const sidewalk of photoFixes.sidewalks) {
    expect(sidewalk.hit.color).toBe('d0ccbd');
    expect(sidewalk.hit.height - sidewalk.paving).toBeCloseTo(0.02, 3);
  }
  expect(photoFixes.extensions.length).toBeGreaterThan(10);
  for (const paving of photoFixes.vratislava) {
    expect(paving.hit.color, JSON.stringify(paving)).toBe('d0ccbd');
    expect(
      paving.hit.height - paving.ground,
      JSON.stringify(paving),
    ).toBeCloseTo(0.075, 2);
    expect(paving.blocked, JSON.stringify(paving)).toBe(false);
  }
  for (const extension of photoFixes.extensions) {
    expect.soft(extension.hit.color, JSON.stringify(extension)).toBe('d0ccbd');
    expect
      .soft(extension.hit.height - extension.paving, JSON.stringify(extension))
      .toBeCloseTo(0.02, 3);
    expect.soft(extension.blocked, JSON.stringify(extension)).toBe(false);
  }
  for (const road of photoFixes.frontageRoad) {
    expect(road.hit.color).toBe('b2b5ae');
    expect(road.hit.height - road.ground).toBeCloseTo(0.055, 3);
  }
  for (const pad of photoFixes.pads)
    for (const height of pad.samples) expect(height).toBeCloseTo(pad.level, 3);
  expect(photoFixes.road.color).toBe('b2b5ae');
  expect(photoFixes.roadBlocked).toBe(false);
  const brickGate = await inspect(`
    const g=await import('/src/world/geo.ts');
    const gate=g.features.find(feature=>feature.id===51700613),frame=g.gateFrame(gate),floor=g.foundation(gate);
    w.scene.updateMatrixWorld(true);
    const hit=(offset,height)=>{
      w.raycaster.set(w.position.clone().set(
        (frame.center[0]+frame.axis[0]*offset+frame.axis[1]*(frame.depth/2+1))*1.5,
        (floor+height)*1.5,
        (frame.center[1]+frame.axis[1]*offset-frame.axis[0]*(frame.depth/2+1))*1.5
      ),w.position.clone().set(-frame.axis[1],0,frame.axis[0]));
      w.raycaster.far=(frame.depth+2)*1.5;
      return w.raycaster.intersectObjects(w.blockers,false).length;
    };
    return {
      passages:g.gateOpenings(gate).flatMap(opening=>[.8,1.5,2].map(height=>({
        offset:opening.offset,height,hits:hit(opening.offset,height)
      }))),
      upperMasonry:hit(0,10)
    };
  `);
  for (const passage of brickGate.passages)
    expect(passage.hits, JSON.stringify(passage)).toBe(0);
  expect(brickGate.upperMasonry).toBeGreaterThan(0);
  const visitorPlaces = await inspect(`
    const g=await import('/src/world/geo.ts'),info=g.informationCentre,cafe=g.citadela;
    w.scene.updateMatrixWorld(true);
    const meshes=w.scene.children.filter(mesh=>mesh.isMesh&&!mesh.isInstancedMesh);
    const down=(point,height)=>{
      w.raycaster.set(w.position.clone().set(point[0]*1.5,height*1.5,point[1]*1.5),w.position.clone().set(0,-1,0));
      w.raycaster.far=15;
      const hit=w.raycaster.intersectObjects(meshes,false)[0];
      return {color:hit?.object.material.color.getHexString(),height:hit?.point.y/1.5};
    };
    const entrance=info.at(-.7,info.depth/2+.4);
    w.raycaster.set(w.position.clone().set(entrance[0]*1.5,(info.ground+1.4)*1.5,entrance[1]*1.5),w.position.clone().set(-Math.sin(info.angle),0,-Math.cos(info.angle)));
    w.raycaster.far=1.5;
    const door=w.raycaster.intersectObjects(meshes,false)[0];
    const shed=g.buildings.find(building=>building.id===49811200);
    if(!shed)throw new Error('Missing restored ivy-covered shed.');
    return {
      roof:down(info.point,info.ground+7),ground:info.ground,door:door?.object.material.color.getHexString(),
      approach:down(g.center(info.apron),info.ground+2),
      restoredRoof:down(g.orientedBounds(shed.points).center,g.foundation(shed)+7),shedGround:g.foundation(shed),
      tables:cafe.tables.map(point=>down(point,g.elevation(...point)+2)),
      loungers:cafe.loungers.map(point=>down(point,g.elevation(...point)+2))
    };
  `);
  expect(visitorPlaces.roof.color).toBe('59635e');
  expect(visitorPlaces.roof.height - visitorPlaces.ground).toBeCloseTo(3.65, 3);
  expect(visitorPlaces.door).toBe('73837b');
  expect(visitorPlaces.approach.color).toBe('b8b1a0');
  expect(visitorPlaces.restoredRoof.color).toBe('a8775c');
  expect(
    visitorPlaces.restoredRoof.height - visitorPlaces.shedGround,
  ).toBeGreaterThan(4);
  expect(visitorPlaces.tables.length).toBeGreaterThanOrEqual(3);
  for (const table of visitorPlaces.tables) expect(table.color).toBe('bcb7a6');
  expect(visitorPlaces.loungers.length).toBeGreaterThanOrEqual(8);
  for (const lounger of visitorPlaces.loungers)
    expect(['d2b58f', 'b6746e']).toContain(lounger.color);
  const kiosks = await inspect(`
    const {kioskSites}=await import('/src/world/kiosks.ts'),g=await import('/src/world/geo.ts');
    const mode=w.mode,previous=w.position.clone();
    w.setMode('chill');
    const results=kioskSites.map(site=>{
      w.position.set(site.approach[0],g.standingElevation(site.approach),site.approach[1]);
      const actor=w.scene.getObjectByName('Kiosk attendant: '+site.id);
      const prompt=w.activity(),reply=w.interact();
      return {id:site.id,attendant:!!actor,rotation:actor?.rotation.y,angle:site.angle,prompt:prompt?.id,reply};
    });
    const customers=w.visitors.filter(visitor=>visitor.model.name.startsWith('Kiosk customer'));
    const loops=customers.map(visitor=>{
      const distance=visitor.stroll.distance;
      visitor.stroll.update(120,visitor.pace);
      return {loop:visitor.stroll.loop,departed:visitor.stroll.departed,moved:visitor.stroll.distance>distance,stops:visitor.stroll.stops.size};
    });
    w.position.copy(previous);w.setMode(mode);
    return {results,loops};
  `);
  expect(kiosks.results).toHaveLength(3);
  for (const kiosk of kiosks.results) {
    expect(kiosk.attendant).toBe(true);
    expect(kiosk.rotation).toBeCloseTo(kiosk.angle, 5);
    expect(kiosk.prompt).toBe(kiosk.id);
    expect(kiosk.reply.kind).toBe('message');
    expect(kiosk.reply.text).toContain(': ');
  }
  expect(kiosks.loops).toHaveLength(6);
  for (const customer of kiosks.loops) {
    expect(customer.loop).toBe(true);
    expect(customer.departed).toBe(false);
    expect(customer.moved).toBe(true);
    expect(customer.stops).toBeGreaterThan(0);
  }
  const streetChecks = await inspect(`
    const g=await import('/src/world/geo.ts'),s=await import('/src/world/surfaces.ts');
    const group=w.scene.getObjectByName('Paving');
    w.scene.updateMatrixWorld(true);
    const materials=group.children.map(mesh=>({name:mesh.name,color:mesh.material.color.getHexString()}));
    const terrain=w.blockers.filter(mesh=>mesh.name==='Terrain'||mesh.name==='Terrain rock');
    const points=s.samplePolyline(g.rotundaStreet.points,2).slice(1,-1).flatMap(point=>{
      const normal=g.projectRoute(point,g.rotundaStreet.points).normal;
      return [-2,0,2].map(offset=>[point[0]+normal[0]*offset,point[1]+normal[1]*offset]);
    });
    points.push([68.3082,106.76358],[68.52926,103.36625],[68.65567,99.68444],[61.62993,58.8394],[37.543447,57.632085],[37.6,57.7],[38,57.8]);
    for(let x=59.5;x<=64;x+=.5)for(let z=59.5;z<=66;z+=.5) {
      const point=[x,z];
      if(g.retainedStreetCorridors.some(c=>g.inside(point,c.polygon))&&!g.blocked(point,g.elevation(x,z)))points.push(point);
    }
    const street=points.flatMap(point=>{
      w.raycaster.set(w.position.clone().set(point[0]*1.5,180,point[1]*1.5),w.position.clone().set(0,-1,0));w.raycaster.far=300;
      const road=w.raycaster.intersectObjects([...group.children,...w.scene.children.filter(mesh=>mesh.isMesh&&!mesh.isInstancedMesh&&mesh.material===w.surfaceMaterials.get('mosaic','#d0ccbd'))],false)[0];
      if(!road)return [{point,missing:true}];
      const earth=w.raycaster.intersectObjects(terrain,false)[0];
      return [{point,road:road.point.y/1.5,earth:earth?.point.y/1.5}];
    });
    return {materials,street};
  `);
  expect(streetChecks.materials).toContainEqual({
    name: 'Paving: cobble',
    color: 'b2b5ae',
  });
  for (const point of streetChecks.street) {
    expect(point.missing, JSON.stringify(point)).not.toBe(true);
    expect(point.road - point.earth, JSON.stringify(point)).toBeGreaterThan(
      0.005,
    );
  }
  const streetMaterials = await inspect(`
    const group=w.scene.getObjectByName('Paving');
    w.scene.updateMatrixWorld(true);
    return [
      [63.333,107.199],
      [4.733,57.589],
      [90.898,106.034],
      [106.383,79.129],
      [15.328,-86.241],
    ].map(point=>{
      w.raycaster.set(w.position.clone().set(point[0]*1.5,300,point[1]*1.5),w.position.clone().set(0,-1,0));
      w.raycaster.far=600;
      return [...new Set(w.raycaster.intersectObjects(group.children,false).map(hit=>hit.object.name))];
    });
  `);
  expect(streetMaterials).toEqual([
    ['Paving: cobble'],
    ['Paving: cobble'],
    ['Paving: cobble'],
    ['Paving: gravel'],
    ['Paving: gravel'],
  ]);
  expect(
    await inspect(`
    const g=await import('/src/world/geo.ts'),group=w.scene.getObjectByName('Paving');
    const point=[570.13,-495.81];
    w.scene.updateMatrixWorld(true);
    w.raycaster.set(w.position.clone().set(point[0]*1.5,300,point[1]*1.5),w.position.clone().set(0,-1,0));
    w.raycaster.far=600;
    return w.raycaster.intersectObjects(group.children,false).length;
  `),
  ).toBe(1);
  const probes = await inspect(`
    const g=await import('/src/world/geo.ts'),s=await import('/src/world/surfaces.ts');
    const group=w.scene.getObjectByName('Paving');
    const rayHits=point=>{
      w.raycaster.set(w.position.clone().set(point[0]*1.5,300,point[1]*1.5),w.position.clone().set(0,-1,0));
      w.raycaster.far=600;
      return w.raycaster.intersectObjects(group.children,false).length;
    };
    const streetSections=[[-46.11,-39.77],[32.18,3.68],[-49.87,44.96],[29.83,62.55]].map(point=>{
      const corridor=g.retainedStreetCorridors.reduce((a,b)=>
        g.projectRoute(point,a.points).distance<g.projectRoute(point,b.points).distance?a:b);
      const normal=g.projectRoute(point,corridor.points).normal;
      return [-4,0,4].map(offset=>{
        const p=[point[0]+normal[0]*offset,point[1]+normal[1]*offset];
        const floor=g.standingElevation(p);
        w.raycaster.set(w.position.clone().set(p[0]*1.5,(floor+.8)*1.5,p[1]*1.5),w.position.clone().set(0,-1,0));
        w.raycaster.far=2;
        const hit=w.raycaster.intersectObjects(w.blockers,false)[0];
        return {point:p,floor,mesh:hit?.point.y/1.5};
      });
    });
    const wall=g.retainedStreetWalls.find(wall=>wall.points.length>20);
    if(!wall)throw new Error('Missing street retaining wall.');
    const edge=wall.points[Math.floor(wall.points.length/2)];
    const centre=g.projectRoute(edge,g.retainedStreetCorridors[0].points).point;
    const from=w.position.clone().set(centre[0],g.elevation(...centre)+.5,centre[1]).multiplyScalar(1.5);
    const to=w.position.clone().set(edge[0]*1.5,from.y,edge[1]*1.5);
    w.raycaster.set(from,to.clone().sub(from).normalize());
    w.raycaster.far=from.distanceTo(to)+1;
    const retainingHits=w.raycaster.intersectObjects(w.blockers,false).length;
    const terrain=w.blockers.filter(mesh=>mesh.name==='Terrain'||mesh.name==='Terrain rock');
    const streetSurfaces=[...group.children,...w.scene.children.filter(mesh=>
      mesh.isMesh&&!mesh.isInstancedMesh&&mesh.material===w.surfaceMaterials.get('mosaic','#d0ccbd'))];
    const renderedStreets=g.retainedStreetCorridors.flatMap(corridor=>
      s.samplePolyline(corridor.points,12).slice(1,-1).flatMap(point=>{
        const normal=g.projectRoute(point,corridor.points).normal;
        return [-4,0,4].map(offset=>{
          const p=[point[0]+normal[0]*offset,point[1]+normal[1]*offset];
          w.raycaster.set(w.position.clone().set(p[0]*1.5,200,p[1]*1.5),w.position.clone().set(0,-1,0));w.raycaster.far=400;
          const earth=w.raycaster.intersectObjects(terrain,false)[0];
          const paving=w.raycaster.intersectObjects(streetSurfaces,false)[0];
          const occupied=g.buildings.some(building=>building.tags.historic!=='city_gate'&&!g.meters(building.tags.min_height,0)&&g.inside(p,building.points)&&!building.holes.some(hole=>g.inside(p,hole)));
          return {point:p,occupied,earth:earth?.point.y/1.5,paving:paving?.point.y/1.5,material:paving?.object.name};
        });
      }));
    const uphill=s.samplePolyline(g.retainedStreetAccess.points,2).slice(2,-1).map(p=>{
      w.raycaster.set(w.position.clone().set(p[0]*1.5,200,p[1]*1.5),w.position.clone().set(0,-1,0));w.raycaster.far=400;
      const earth=w.raycaster.intersectObjects(terrain,false)[0];
      const paving=w.raycaster.intersectObjects(group.children,false)[0];
      return {point:p,earth:earth?.point.y/1.5,paving:paving?.point.y/1.5,material:paving?.object.name};
    });
    const exterior=[];
    for(const id of [351280742,1303802776,26694438,26694442]) {
      const feature=g.paths.find(p=>p.id===id),old=s.pathRibbon(feature.points,g.pathWidth(feature),.055,(x,z)=>g.featureElevation(feature,[x,z]));
      const p=old.attributes.position;
      for(let i=0;i<p.count && exterior.length<5;i+=3) {
        const point=[(p.getX(i)+p.getX(i+1)+p.getX(i+2))/3,(p.getZ(i)+p.getZ(i+1)+p.getZ(i+2))/3];
        const terrace=g.rampartTerrace(point);
        if(terrace && !g.inside(point,g.courtBankBoundary) &&
          g.projectRoute(point,g.courtBankBoundary).distance>.15 &&
          g.featureElevation(feature,point)>terrace.level-1.3)
          exterior.push({point,hits:rayHits(point)});
      }
      old.dispose();
    }
    const park=[24376653,24376654,24376655,351536140,351536142].map(id=>{
      const feature=g.paths.find(p=>p.id===id);
      const points=s.samplePolyline(feature.points,5);
      const point=points[Math.floor(points.length/2)];
      return {id,hits:rayHits([point[0]+.013,point[1]+.019])};
    });
    return {streetSections,retainingHits,renderedStreets,uphill,exterior,park};
  `);
  for (const section of probes.streetSections) {
    for (const sample of section) {
      expect(sample.floor).toBeCloseTo(section[1].floor, 3);
      expect(sample.mesh).toBeCloseTo(sample.floor, 0);
    }
  }
  expect(probes.retainingHits).toBeGreaterThan(0);
  for (const sample of [...probes.renderedStreets, ...probes.uphill]) {
    if (sample.occupied) {
      expect(sample.paving, JSON.stringify(sample)).toBeNull();
      continue;
    }
    expect(sample.paving, JSON.stringify(sample)).toBeDefined();
    expect(sample.earth, JSON.stringify(sample)).toBeDefined();
    expect(
      sample.paving - sample.earth,
      JSON.stringify(sample),
    ).toBeGreaterThan(0.01);
    expect(sample.paving - sample.earth, JSON.stringify(sample)).toBeLessThan(
      0.15,
    );
  }
  for (const sample of probes.uphill)
    expect(sample.material, JSON.stringify(sample)).toBe('Paving: gravel');
  for (const point of [
    [-46.11, -39.77],
    [-49.87, 44.96],
  ]) {
    const before = await inspect(`
      const g=await import('/src/world/geo.ts'),p=${JSON.stringify(point)};
      w.position.set(p[0],g.standingElevation(p),p[1]);w.jumpVelocity=0;
      w.yaw=${point[0] < -48 ? -Math.PI / 2 : -1.1};
      return w.position.toArray();
    `);
    await page.keyboard.down('w');
    await page.waitForTimeout(500);
    await page.keyboard.up('w');
    const after = await inspect('return w.position.toArray();');
    expect(
      Math.hypot(after[0] - before[0], after[2] - before[2]),
    ).toBeGreaterThan(0.5);
    expect(Math.abs(after[1] - before[1])).toBeLessThan(0.5);
  }
  expect(probes.exterior.length).toBeGreaterThan(0);
  expect(
    probes.exterior.every((p: { hits: number }) => p.hits === 0),
    JSON.stringify(probes.exterior),
  ).toBe(true);
  expect(
    probes.park.every((p: { hits: number }) => p.hits === 1),
    JSON.stringify(probes.park),
  ).toBe(true);
  await page.keyboard.press('p');
  const progress = await inspect(`
    const progress=w.adventure.snapshot();
    w.setMode('chill');w.setFlying(true);w.paused=true;w.setTime("day");
    return progress;
  `);
  for (const view of [
    {
      name: 'cathedral-retaining-street',
      point: [30, 62.5],
      yaw: -Math.PI / 2,
      zoom: 9,
      pitch: 0.18,
      height: 0,
    },
    {
      name: 'brick-gate-retaining-street',
      point: [-46, -40],
      yaw: -1.1,
      zoom: 10,
      pitch: 0.18,
      height: 0,
    },
    {
      name: 'charles-iv-paving',
      point: [576, -485],
      yaw: 0,
      zoom: 42,
      pitch: 1,
    },
    {
      name: 'stulcovy-statue-paths',
      point: [-220, -144],
      yaw: 0.2,
      zoom: 48,
      pitch: 1,
    },
    {
      name: 'sculpture-garden-paths',
      point: [-217, 52],
      yaw: -0.3,
      zoom: 48,
      pitch: 1,
    },
    {
      name: 'rotunda-brick-gate-street',
      point: [-41, -38],
      yaw: -1.1,
      zoom: 45,
      pitch: 0.8,
    },
    {
      name: 'v-pevnosti-unified-street',
      point: [210, 265],
      yaw: 2.7,
      zoom: 44,
      pitch: 0.85,
    },
    {
      name: 'rampart-path-boundary',
      point: [-257, 90],
      yaw: -1.5,
      zoom: 38,
      pitch: 0.9,
    },
    {
      name: 'preserved-karlachovy-paths',
      point: [-30, 18],
      yaw: -0.7,
      zoom: 55,
      pitch: 1,
    },
  ]) {
    await inspect(`
      const g=await import('/src/world/geo.ts'),p=${JSON.stringify(view.point)};
      w.position.set(p[0],g.standingElevation(p)+${'height' in view ? view.height : 20},p[1]);w.jumpVelocity=0;
      w.yaw=${view.yaw};w.zoom=${view.zoom};w.pitch=${view.pitch};
      w.camera.position.copy(w.position).multiplyScalar(1.5).add(w.position.clone().set(0,30,30));
    `);
    await page.waitForTimeout(650);
    await page.screenshot({ path: `test-results/${view.name}.png` });
  }
  await page.keyboard.press('p');
  await inspect(`
    w.setFlying(false);w.setMode('adventure',${JSON.stringify(progress)});
    w.paused=false; w.adventure.enemies.forEach(e=>{w.adventure.defeated.add(e.id);e.defeatTime=0;});
    w.adventure.weapon='sword';w.adventure.melee='sword';w.adventure.coins=17;
    w.adventure.arrows=5;w.adventure.hasBow=true;w.adventure.explored.add('rotunda');
  `);
  await expect(
    page.getByRole('status', { name: 'Knight status' }),
  ).toContainText('0 remaining');
  await page.getByRole('button', { name: 'Start another raid' }).click();
  await expect
    .poll(() =>
      inspect('return w.adventureModels.enemies.filter(e=>e.visible).length;'),
    )
    .toBe(24);
  expect(
    await inspect(
      'return {weapon:w.adventure.weapon,coins:w.adventure.coins,arrows:w.adventure.arrows,charted:w.adventure.explored.has("rotunda")};',
    ),
  ).toEqual({
    weapon: 'sword',
    coins: 17,
    arrows: 5,
    charted: true,
  });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem('vysehrad-adventure-v1') ?? '{}')
            .defeated?.length,
      ),
    )
    .toBe(0);
  await inspect(`
    const g=await import('/src/world/geo.ts'),p=[-41,-38];
    w.position.set(p[0],g.standingElevation(p),p[1]);w.jumpVelocity=0;w.yaw=-1.1;
  `);
  const before = await inspect('return w.position.toArray();');
  await page.keyboard.down('w');
  await expect
    .poll(async () => {
      const point = await inspect('return w.position.toArray();');
      return Math.hypot(point[0] - before[0], point[2] - before[2]);
    })
    .toBeGreaterThan(0.8);
  await page.keyboard.up('w');
  expect(errors).toEqual([]);
  await cdp.detach();
});
