// SPDX-License-Identifier: AGPL-3.0-only
// The market's categories (design/market.md §3): UNSPSC codes, eight digits, four levels of two (segment, family, class,
// commodity). Codes from UNSPSC; labels ours. The UNSPSC titles are UNDP's and their redistribution terms could not be
// confirmed, so none of them is bundled. What is: the numeric structure an operator types or pastes, and our own short
// English label and search words for the 57 segments and for the families and classes of everyday goods and services
// (DATA below), indexed word → codes at import. A word search resolves offline to the most specific codes it names; a
// publisher posts one row per entry for its code, its class and its family (rowCodes, at most 3), so a word search finds it.
//
//   catOf(code)        → the relay's category hash: hex SHA-256("sigelo-listing/0" ‖ "unspsc:<code>")
//   checkCode(x)       → "unspsc:<8 digits>" from "50201706", "unspsc:50201706" or "50 20 17 06", or throws market_cat
//   segmentOf, familyOf, classOf(code); levelOf(code) → segment | family | class | commodity; labelOf(code)
//   rowCodes(code)     → the codes a listed entry posts rows for: itself, its class and its family (never its segment)
//   chainOf(code)      → the code and every level above it, most specific first
//   search(q)          → [{ code, label, level }], at most 8: codes typed in q, then the codes its words name, ranked
//   lookupCodes(codes) → the codes a search asks the relay for: a segment stands for itself and its labelled families
//   narrower(code)     → [{ code, label, level }]: the labelled codes one level below (a segment's families, a family's classes)
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { MsgError } from './kdf.mjs';

export const LISTING_V = 'sigelo-listing/0';
export const NOTE = 'Codes from UNSPSC (UNDP); labels and search words ours: no UNSPSC titles are bundled.';
const fail = (check, why) => { throw new MsgError(check, why); };

// [segment, our label, our search words]
export const SEGMENTS = [
  ['10', 'Plants, animals and their supplies', 'plant plants seed seeds flower flowers animal animals pet pets livestock garden'],
  ['11', 'Raw minerals, fibres, natural materials', 'mineral minerals ore stone fibre fiber wool cotton leather hide timber raw'],
  ['12', 'Chemicals and gases', 'chemical chemicals gas gases acid solvent reagent elastomer'],
  ['13', 'Resins, rubber, foam and film', 'resin rubber foam film plastic plastics polymer'],
  ['14', 'Paper and paper products', 'paper cardboard carton tissue envelope envelopes'],
  ['15', 'Fuels and lubricants', 'fuel fuels diesel petrol gasoline oil lubricant grease coal wood pellets firewood'],
  ['20', 'Mining and drilling machinery', 'mining drilling drill rig quarry'],
  ['21', 'Farm, fishing and forestry machinery', 'tractor harvester farm farming fishing forestry machinery'],
  ['22', 'Construction machinery', 'excavator crane bulldozer construction machinery'],
  ['23', 'Industrial manufacturing machinery', 'machine machines lathe cnc press industrial manufacturing'],
  ['24', 'Material handling, storage and packaging', 'forklift pallet pallets shelving storage packaging box boxes container crate'],
  ['25', 'Vehicles and parts', 'car cars vehicle vehicles truck bike bicycle motorcycle tyre tire boat parts'],
  ['26', 'Power generation and distribution', 'generator solar panel battery batteries cable cables power transformer inverter'],
  ['27', 'Tools and workshop machines', 'tool tools drill hammer saw wrench screwdriver'],
  ['30', 'Building materials and structures', 'brick bricks cement concrete timber lumber window door roof tiles insulation building'],
  ['31', 'Components and supplies', 'nail nails screw screws bolt bolts nut bearing spring gasket glue tape'],
  ['32', 'Electronic components', 'chip chips resistor capacitor transistor circuit semiconductor electronic'],
  ['39', 'Electrical systems and lighting', 'lamp lamps light lights lighting bulb led switch socket wiring'],
  ['40', 'Pipes, pumps, heating and ventilation', 'pipe pipes pump pumps valve heating ventilation hvac boiler radiator plumbing'],
  ['41', 'Laboratory and measuring equipment', 'laboratory lab microscope scale scales meter measuring sensor thermometer'],
  ['42', 'Medical equipment and supplies', 'medical bandage syringe gloves wheelchair dental hospital'],
  ['43', 'Computers, telecom and broadcast gear', 'computer computers laptop phone phones smartphone tablet server router software network printer'],
  ['44', 'Office equipment and supplies', 'office pen pens stapler folder desk stationery toner'],
  ['45', 'Printing, photo and audio-visual gear', 'camera cameras photo projector speaker speakers microphone printing'],
  ['46', 'Security, safety and defence equipment', 'safety security helmet alarm lock locks extinguisher protective'],
  ['47', 'Cleaning gear and products', 'cleaning cleaner detergent soap mop broom vacuum'],
  ['48', 'Service industry machinery', 'vending espresso machine kitchen catering restaurant equipment'],
  ['49', 'Sports and recreation equipment', 'sport sports ball fitness gym camping bicycle ski fishing'],
  ['50', 'Food, beverages and tobacco', 'food foods groceries grocery drink drinks beverage beverages produce deli tobacco cigarettes'],
  ['51', 'Medicines and pharmaceuticals', 'medicine medicines drug drugs vitamin vitamins pharmaceutical'],
  ['52', 'Home appliances and consumer electronics', 'appliance appliances fridge washer oven television tv radio household kitchenware cookware'],
  ['53', 'Clothing, luggage and personal care', 'clothes clothing shirt shoes dress jacket bag bags luggage cosmetics shampoo perfume'],
  ['54', 'Watches, jewellery and gems', 'watch watches jewellery jewelry ring necklace gem gems gold silver'],
  ['55', 'Books, print and published media', 'book books magazine ebook sign signs label labels print'],
  ['56', 'Furniture and home decor', 'furniture chair chairs table tables sofa bed beds carpet curtain'],
  ['60', 'Toys, games, arts, crafts, teaching aids', 'toy toys game games puzzle art craft crafts paint instrument instruments music'],
  ['64', 'Financial instruments', 'bond bonds share shares certificate'],
  ['70', 'Farming, fishing and forestry services', 'farming harvest gardening landscaping forestry'],
  ['71', 'Mining, oil and gas field services', 'mining oilfield well'],
  ['72', 'Building and maintenance services', 'renovation repair repairs plumber electrician painter builder construction maintenance roofing'],
  ['73', 'Manufacturing services', 'manufacturing machining fabrication welding printing3d production'],
  ['76', 'Industrial and building cleaning', 'cleaning janitorial disinfection waste'],
  ['77', 'Environment, recycling and pollution', 'environmental recycling pollution waste'],
  ['78', 'Transport, storage and mail services', 'transport delivery courier shipping freight moving taxi storage warehouse mail'],
  ['80', 'Business and professional services', 'consulting consultant marketing accounting legal lawyer translation recruiting administration management'],
  ['81', 'Engineering, research and IT services', 'software development programming developer engineering research hosting website app agent ai data'],
  ['82', 'Writing, design and art services', 'design designer writing editing graphic illustration photography video art copywriting'],
  ['83', 'Utilities and public sector services', 'water electricity utility utilities internet'],
  ['84', 'Money, banking and insurance', 'insurance bank banking loan finance tax accounting'],
  ['85', 'Health and medical care', 'health healthcare doctor nurse therapy massage dentist care'],
  ['86', 'Education and training', 'course courses lesson lessons tutoring training teaching education coaching language'],
  ['90', 'Travel, food, lodging, entertainment', 'travel hotel lodging room catering restaurant event events tour tours entertainment'],
  ['91', 'Personal and household services', 'cleaning babysitting childcare hairdresser haircut beauty laundry pet petcare household'],
  ['92', 'Public order and security services', 'guard guarding security patrol'],
  ['93', 'Civic and community services', 'community charity political civic'],
  ['94', 'Organisations and clubs', 'club clubs association membership organisation organization'],
  ['95', 'Land, buildings and real estate', 'land house apartment flat property real estate building rent lease'],
].map(([s, label, words]) => ({ segment: s, label, words: words.split(' ') }));
const BY_SEGMENT = new Map(SEGMENTS.map((x) => [x.segment, x]));
// Families (4 digits, + "0000") and classes (6 digits, + "00") of everyday goods and services: the code, our label
// (≤ 40 characters), then our search words, comma-separated (≤ 12; phrases match as consecutive words).
const DATA = `
1010 Farm and other live animals | animal, animals, livestock, poultry, chickens, cattle, sheep, goats, pigs, horses, bees
101015 Farm animals: cattle, pigs, sheep | cattle, cow, cows, pig, pigs, sheep, goat, goats, horse, horses, calves, lambs
101016 Poultry and other birds | chicken, chickens, hen, hens, duck, ducks, poultry, bird, birds, turkey, quail, geese
101017 Fish, alive | live fish, koi, goldfish, fingerlings, aquarium fish, fry
101019 Bees and other insects | bee, bees, bee colony, queen bee, insect, insects, beehive, mealworms
1011 Pet supplies | pet supplies, leash, collar, cat litter, pet toy, pet bed, aquarium, cage, scratching post, pet bowl
1012 Animal feed and pet food | feed, fodder, hay, pet food, dog food, cat food, bird seed, fish food, animal feed
101215 Farm animal feed | hay, silage, fodder, cattle feed, pig feed, poultry feed, straw, alfalfa, horse feed, mineral lick
101218 Food for dogs and cats | dog food, cat food, kibble, dog treats, cat treats, wet food, puppy food
1015 Seeds, bulbs and young plants | seed, seeds, bulb, bulbs, seedling, seedlings, cuttings, saplings, plug plants
101515 Seeds and starts for vegetables | vegetable seeds, tomato seeds, herb seeds, starter plants, veg plants
101519 Flower seeds and bulbs | flower seeds, tulip bulbs, daffodil bulbs, wildflower seeds, flower bulbs
1016 Garden plants, trees and shrubs | plant, plants, tree, trees, shrub, shrubs, houseplant, houseplants, potted plant, bonsai, hedge
101615 Young trees and bushes | fruit tree, fruit trees, bush, bushes, hedge plants, sapling, conifer, olive tree
101616 Flowering plants in pots | potted flowers, flowering plants, rose bush, orchid plant, geranium, lavender plant
101618 Green plants, ferns and grasses | fern, ferns, succulent, succulents, cactus, cacti, ornamental grass, foliage plant
1017 Fertiliser, weed killer, soil improver | fertiliser, fertilizer, compost, manure, weed killer, herbicide, soil improver, plant food, mulch
101715 Organic fertiliser and compost | compost, manure, organic fertilizer, organic fertiliser, bone meal, worm castings, seaweed feed
101716 Mineral fertiliser | npk, urea, nitrate, potash, phosphate, lawn feed
1019 Pest control: sprays and traps | pesticide, insecticide, insect spray, repellent, mouse trap, rat trap, fly trap, mosquito, slug pellets, ant bait
1030 Roses, freshly cut | roses, rose, cut roses, red roses, rose bouquet
1034 Bouquets of fresh flowers | bouquet, bouquets, flowers, cut flowers, flower arrangement, florist, wedding flowers, posy
1110 Ores, metals and minerals | ore, ores, metal, metals, iron, copper, aluminium, aluminum, steel, zinc, tin, mineral
1111 Soil, sand, stone and clay | soil, sand, gravel, stone, stones, clay, pebbles, rock, rocks, earth, boulders
111115 Topsoil and earth | topsoil, garden soil, potting soil, potting compost, dirt, loam
111116 Natural stone | granite, marble, slate, limestone, sandstone, quartzite, travertine, basalt
111117 Sand of all kinds | sand, building sand, play sand, silica sand, sharp sand
1112 Wood, bark, cork and plant fibre | wood, logs, bark, cork, bamboo, rattan, straw, wood chips, sawdust, reeds
1114 Scrap and recyclable waste | scrap, scrap metal, waste paper, recyclables, used plastic, e waste, cullet, rags
1115 Fibre, thread and yarn | yarn, thread, threads, fibre, fiber, wool yarn, cotton thread, embroidery thread, sewing thread, roving
111517 Yarn for knitting and weaving | yarn, knitting yarn, wool, crochet yarn, merino, alpaca yarn, sock yarn
1116 Fabric and leather | fabric, fabrics, cloth, textile, textiles, leather, linen, denim, felt, upholstery fabric, velvet
111617 Cotton cloth | cotton fabric, cotton, muslin, calico, canvas, poplin, jersey fabric
111623 Leather hides | leather, hide, hides, suede, cowhide, sheepskin, nubuck
1214 Chemical elements and gases | gas, oxygen, nitrogen, helium, argon, co2, hydrogen, gas cylinder
1217 Dyes and pigments | dye, dyes, pigment, pigments, colourant, colorant, food colouring, food coloring, fabric dye
1218 Waxes and technical oils | wax, waxes, paraffin, beeswax, candle wax, soy wax, mineral oil
1219 Solvents and thinners | solvent, solvents, acetone, isopropyl, isopropanol, turpentine, white spirit, methanol, ethanol
1310 Rubber, raw and processed | rubber, latex, silicone rubber, neoprene, elastomer, rubber sheet
1311 Resins and plastic raw material | resin, epoxy, epoxy resin, rosin, plastic granules, acrylic, pvc, polyethylene, polymer, polyester resin
1410 Paper stock and pulp | pulp, paper roll, kraft paper, cardboard sheets, paperboard, newsprint
1411 Paper goods | paper, printer paper, copy paper, notepad, tissue, toilet paper, kitchen roll, napkins, cardboard
141115 Paper for printers and writing | a4, a4 paper, printer paper, copy paper, notebook, notebooks, notepad, writing pad, letter paper, exercise book
141117 Tissue, toilet paper, napkins | toilet paper, toilet roll, tissue, tissues, paper towel, kitchen roll, napkin, napkins, serviettes, facial tissue
1510 Fuel for engines and heating | fuel, diesel, petrol, gasoline, kerosene, heating oil, firewood, pellets, charcoal, briquettes
151015 Petrol, diesel and kerosene | petrol, gasoline, diesel, kerosene, jet fuel, lpg, adblue
151016 Wood, coal and solid fuel | firewood, logs, wood pellets, charcoal, coal, briquettes, kindling, fire lighters, heat logs
1511 Bottled and piped fuel gas | propane, butane, gas bottle, gas cylinder, camping gas, natural gas, cooking gas
1512 Engine oil, grease and lubricants | engine oil, motor oil, lubricant, lubricants, grease, gear oil, wd40, chain oil, rust protection, hydraulic oil
2110 Farm, garden and forest machines | tractor, tractors, harvester, plough, plow, mower, lawn mower, chainsaw, sprayer, tiller, farm machinery
211015 Soil working machines | plough, plow, tiller, rotavator, cultivator, harrow, disc harrow, subsoiler
211017 Harvesting machines | combine, combine harvester, harvester, baler, reaper, mower conditioner, forage harvester
211025 Irrigation gear | irrigation, sprinkler, sprinklers, drip irrigation, garden hose, watering, water timer, soaker hose
2111 Fishing and fish farm gear | fishing net, fishing nets, fish farm, aquaculture, trawl, buoy, fish cage, net cage
2210 Diggers, cranes and site machines | excavator, digger, mini digger, crane, bulldozer, loader, backhoe, compactor, dumper, concrete mixer, skid steer
2318 Food processing machinery | food processing, bakery machine, bottling machine, brewing equipment, meat grinder, dough sheeter, filling machine
2324 Machines that cut metal | lathe, milling machine, cnc, plasma cutter, laser cutter, metal saw, band saw, drill press
2326 3D printers and prototyping | 3d printer, 3d printers, 3d printing, filament, resin printer, prototyping
2327 Welding and soldering gear | welder, welding machine, mig, tig, arc welder, soldering iron, solder, welding rods, welding wire
2410 Lifting, moving and shelving | forklift, pallet truck, hoist, conveyor, shelving, racking, trolley, hand truck, winch, lifting gear
241015 Forklifts and hand trucks | forklift, forklifts, pallet jack, pallet truck, hand truck, sack truck, dolly, platform trolley
241020 Shelving and racks | shelving, shelves, shelf, rack, racks, racking, storage rack, pallet racking
2411 Containers, bins and pallets | container, containers, crate, crates, pallet, pallets, barrel, barrels, drum, drums, tank, tote
241115 Sacks and big bags | sack, sacks, bulk bag, big bag, jute bag, sandbag, sandbags, woven bag, fibc
241127 Wooden and plastic pallets | pallet, pallets, euro pallet, euro pallets, skid, plastic pallet
241128 Shipping containers | shipping container, sea container, 20ft container, 40ft container, cargo container, reefer
241131 Cardboard and storage boxes | box, boxes, cardboard box, moving boxes, storage box, carton, cartons, shoebox
2412 Packaging for products | packaging, pouch, pouches, jar, jars, bottle, bottles, gift box, food packaging, takeaway box
241215 Retail boxes, pouches and paper bags | pouch, pouches, paper bag, paper bags, gift box, mailer box, takeaway box, stand up pouch, cake box
241220 Bottles and jars | bottle, bottles, jar, jars, glass jar, mason jar, vial, vials, flask, dropper bottle
2414 Wrapping, cushioning, packing tape | bubble wrap, stretch film, packing tape, packing peanuts, strapping, wrap, padding, void fill, tissue paper
2510 Cars, trucks and motorbikes | car, cars, vehicle, vehicles, truck, van, bus, motorbike, motorcycle, scooter, suv, pickup
251015 Cars, vans and buses | car, cars, automobile, suv, minivan, van, bus, minibus, electric car, used car, hatchback, estate car
251016 Trucks and goods vehicles | truck, trucks, lorry, lorries, delivery van, tipper, dump truck, pickup truck, box truck, refrigerated truck
251018 Motorbikes and scooters | motorbike, motorbikes, motorcycle, motorcycles, scooter, moped, e scooter, quad, atv, dirt bike
2511 Boats and ships | boat, boats, ship, ships, yacht, sailboat, dinghy, canoe, kayak, jet ski, vessel
251118 Leisure boats | yacht, sailboat, motorboat, dinghy, canoe, kayak, jet ski, inflatable boat, rowing boat, narrowboat
2513 Aircraft, gliders and drones | aircraft, airplane, plane, helicopter, glider, drone, drones, uav, quadcopter
2516 Bikes and e-bikes | bicycle, bicycles, bike, bikes, e bike, ebike, cargo bike, tricycle, mountain bike, road bike, folding bike
251615 Pedal bikes | kids bike, tandem, bmx, mountain bike, road bike, gravel bike, city bike, balance bike
2517 Vehicle parts | car parts, spare parts, auto parts, brake, brakes, exhaust, wiper, wipers, headlight, mirror, bumper, car battery
251717 Brakes and brake parts | brake, brakes, brake pads, brake discs, brake rotor, caliper, brake fluid
251719 Wheels and rims | wheel, wheels, rim, rims, alloy wheels, hubcap, hubcaps, wheel nuts
251725 Tyres and inner tubes | tyre, tyres, tire, tires, inner tube, winter tyres, winter tires, summer tyres, all season tyres
251737 Exhaust parts | exhaust, muffler, silencer, catalytic converter, dpf, exhaust pipe
251746 Car seats and seat covers | car seat, car seats, seat cover, seat covers, seat cushion
251747 Bike parts and accessories | bike parts, bicycle parts, saddle, pedals, bike chain, derailleur, handlebar, bike pump, bike light, pannier, bike helmet
251750 EV chargers | ev charger, wallbox, charging station, charge point, charging cable, type 2 cable
2518 Trailers, caravans and truck bodies | trailer, trailers, caravan, caravans, horse trailer, car trailer, chassis, truck body, camper
251817 Goods trailers | utility trailer, box trailer, flatbed trailer, tipping trailer, car transporter
2610 Motors and engines | motor, motors, engine, engines, electric motor, outboard, outboard motor, servo, stepper motor
261015 Combustion engines | diesel engine, petrol engine, gas engine, small engine, marine engine, replacement engine
2611 Batteries, generators, drive parts | battery, batteries, generator, generators, belt, belts, gear, gears, pulley, gearbox, clutch
261116 Generators | generator, generators, genset, diesel generator, portable generator, solar generator, power station, inverter generator
261117 Batteries and chargers | battery, batteries, aa, aaa, rechargeable, lithium battery, car battery, charger, battery charger, power bank, lifepo4
2612 Electric wire and cable | cable, cables, wire, wires, electrical cable, copper wire, power cable, wiring loom, cable harness
2613 Solar, wind and power plants | solar, solar panel, solar panels, pv, photovoltaic, wind turbine, inverter, power plant, solar kit, solar system
2711 Hand and power tools | tool, tools, hand tools, hammer, screwdriver, wrench, pliers, saw, drill, power tools, chisel
271115 Knives, cutters, snips, pliers | utility knife, stanley knife, cutter, snips, shears, bolt cutter, crimper, pliers, punch, wire cutter
271116 Hammers and mallets | hammer, hammers, mallet, sledgehammer, claw hammer, anvil
271117 Spanners and screwdrivers | wrench, wrenches, spanner, spanners, screwdriver, screwdrivers, socket set, allen key, hex key, torque wrench
271118 Tape measures, levels, squares | tape measure, measuring tape, spirit level, square, ruler, laser level, plumb line, chalk line
271119 Files, chisels, planes, rasps | file, files, chisel, chisels, plane, rasp, wire brush, sharpening stone, whetstone, hand sander
271120 Garden hand tools | spade, shovel, rake, hoe, pruner, secateurs, hedge shears, wheelbarrow, lawnmower, axe, garden fork, trowel
271121 Clamps and vices | clamp, clamps, vice, vise, g clamp, c clamp, bar clamp
271127 Electric power tools | drill, cordless drill, impact driver, angle grinder, grinder, circular saw, jigsaw, sander, power tool, router, multitool
271132 Tool sets | tool kit, toolkit, tool set, toolbox, tool box, tool chest
2713 Air tools and fittings | air tools, pneumatic, nail gun, impact wrench, air hose, air fittings, spray gun
3010 Beams, profiles and sheet stock | beam, beams, steel beam, steel profile, sheet metal, metal sheet, angle iron, girder, steel tube, plate steel
3011 Cement, mortar, plaster, gravel | cement, concrete, mortar, plaster, gravel, aggregate, lime, screed, grout, rebar
301115 Ready mix concrete and mortar | ready mix, mortar, premix, concrete mix, mortar mix, postcrete
301116 Cement bags and building lime | portland cement, cement bag, hydrated lime, quicklime, building lime
301117 Plaster and gypsum | plaster, gypsum, render, stucco, skim plaster, multi finish
301118 Gravel and crushed stone | gravel, crushed stone, chippings, ballast, pebbles, hardcore, scalpings, pea gravel
3012 Paving, asphalt and landscaping | paving, pavers, asphalt, tarmac, kerb, curb, paving stones, paving slabs, block paving, artificial grass
3013 Bricks, blocks and tiles | brick, bricks, block, blocks, tile, tiles, flagstone, cinder block, breeze block
301316 Clay and concrete bricks | brick, bricks, clay brick, facing brick, firebrick, engineering brick, reclaimed bricks
301317 Floor and wall tiles, slabs | tile, tiles, floor tiles, wall tiles, ceramic tiles, porcelain tiles, slabs, flagstones, mosaic tiles
3014 Thermal and sound insulation | insulation, mineral wool, rockwool, glass wool, polystyrene, eps, xps, foam board, soundproofing, pir board
3015 Roofing, cladding and fencing | roof, roofing, shingles, roof tiles, gutter, gutters, cladding, siding, fence, fencing
301515 Roof covering: tiles, felt, sheets | roof tiles, shingles, roofing felt, roof sheets, slate roof, corrugated sheet, epdm, roof membrane
301517 Gutters and downpipes | gutter, gutters, downpipe, downpipes, downspout, rain gutter, guttering
301520 Fences and fence panels | fence, fences, fencing, fence panel, fence panels, fence post, chain link, wire fence, picket fence
3016 Flooring, walls, ceilings, kitchens | flooring, laminate, drywall, plasterboard, ceiling, kitchen cabinets, worktop, countertop, skirting, stairs
301615 Plasterboard and wall panels | drywall, plasterboard, wall panel, wall panels, wallboard, paneling, panelling
301617 Floor coverings: wood, laminate | flooring, laminate, parquet, vinyl flooring, hardwood floor, floorboards, lvt, linoleum, engineered wood
301618 Kitchen and built in cabinets | kitchen cabinets, cabinets, cupboard, cupboards, fitted kitchen, built in wardrobe, kitchen units
301622 Worktops | worktop, worktops, countertop, countertops, kitchen counter, quartz worktop
3017 Openings: doors, windows, gates | door, doors, window, windows, glass, glazing, gate, gates, garage door, skylight
301715 Interior and front doors | front door, interior door, fire door, sliding door, internal doors, composite door
301716 Window units | window, windows, double glazing, upvc window, sash window, casement window, roof window
301717 Glass panes and sheets | glass, glass pane, glass sheet, tempered glass, safety glass, glazing, mirror glass, toughened glass
301720 Garden and driveway gates | gate, gates, garden gate, driveway gate, side gate
301721 Up and over and roller garage doors | garage door, garage doors, roller door, garage door opener, sectional door
3018 Bathroom and kitchen fixtures | toilet, sink, basin, bathtub, bath, shower, tap, taps, faucet, bidet, shower head
301815 Toilets, basins and baths | toilet, toilets, wc, basin, washbasin, sink, sinks, bathtub, bath, urinal, bidet, shower tray
301817 Taps and mixers | tap, taps, faucet, faucets, mixer tap, kitchen tap, basin tap
3019 Ladders, scaffolds and site covers | ladder, ladders, scaffold, scaffolding, step ladder, trestle, tarp, tarpaulin, dust sheet
3115 Rope, chain, cord and straps | rope, ropes, chain, chains, cord, twine, string, strap, straps, wire rope
311515 Rope of all kinds | climbing rope, mooring rope, nylon rope, jute rope, polypropylene rope
311516 Metal chain | link chain, lifting chain, steel chain, anchor chain
311519 Strapping and ratchet straps | ratchet strap, ratchet straps, tie down, webbing, lashing, cargo strap
311521 Cord, twine and string | paracord, bungee cord, garden twine, jute twine, baler twine
3116 Fasteners and hardware | fastener, fasteners, hardware, screws, nails, bolts, washers, hinges, brackets, hooks, fixings
311615 Screws of all kinds | screw, screws, wood screws, drywall screws, machine screws, self tapping screws, decking screws
311616 Bolts, hex and carriage | bolt, bolts, hex bolt, carriage bolt, coach bolt, anchor bolt
311617 Threaded nuts for bolts | nut, nuts, hex nut, lock nut, wing nut, nyloc
311618 Flat and spring washers | washer, washers, flat washer, spring washer, lock washer
311619 Metal springs | spring, springs, coil spring, compression spring, tension spring
311620 Nails and tacks | nail, nails, wire nails, roofing nails, brad, brads, tacks, panel pins, masonry nails, staples
311621 Wall plugs and anchors | wall plug, wall plugs, anchor, anchors, rawlplug, dowel, expansion anchor
311622 Rivets, blind and solid | rivet, rivets, pop rivet, blind rivet
311624 Hinges and assorted fasteners | hinge, hinges, door hinge, cabinet hinge, cable tie, cable ties, split pin
311625 Shelf and corner brackets | bracket, brackets, angle bracket, shelf bracket, corner brace, joist hanger
311626 Hooks for hanging | hook, hooks, coat hook, s hook, cup hook, eye hook
311628 Handles, knobs and door stops | handle, handles, knob, knobs, door stop, door handle, cabinet handle, shim
311629 Hose and pipe clamps | hose clamp, jubilee clip, pipe clamp, worm clamp
3117 Bearings, wheels and gears | bearing, bearings, bushing, castor, castors, caster, casters, gear, gears, sprocket, pulley wheel
3119 Abrasives and sandpaper | sandpaper, abrasive, abrasives, grinding disc, sanding disc, polishing, emery, steel wool, flap disc
3120 Tape, glue and sealant | glue, adhesive, tape, duct tape, sealant, silicone, caulk, super glue, wood glue, masking tape
312015 Adhesive tapes | duct tape, masking tape, electrical tape, packing tape, double sided tape, gaffer tape, insulating tape
312016 Glue for wood, paper and plastic | glue, adhesive, super glue, wood glue, pva, hot glue, contact adhesive, epoxy glue, glue sticks
312017 Silicone and joint sealants | sealant, silicone, caulk, caulking, mastic, sealer, expanding foam
3121 Paint, primer and varnish | paint, paints, primer, varnish, stain, lacquer, wood stain, wall paint, emulsion, enamel, wood oil
312115 Wall, wood and metal paint | wall paint, emulsion, primer, undercoat, gloss, enamel, spray paint, masonry paint, chalk paint
312119 Brushes, rollers and painting kit | paint brush, paintbrush, paint roller, roller, paint tray, masking film, drop cloth, paint sprayer
3210 Chips and circuit boards | chip, chips, pcb, circuit board, microcontroller, integrated circuit, ic, module, dev board
3211 Diodes, transistors and LEDs | diode, diodes, transistor, transistors, led chip, thyristor, mosfet, semiconductor
3212 Resistors, capacitors and coils | resistor, resistors, capacitor, capacitors, inductor, coil, potentiometer, crystal oscillator
3910 Bulbs and lamps | bulb, bulbs, light bulb, lightbulb, led bulb, fluorescent tube, halogen, lamp, lamps
3911 Light fittings | light fitting, light fixture, ceiling light, chandelier, pendant light, spotlight, floodlight, wall light, lighting, led strip
391115 Indoor light fittings | ceiling light, chandelier, pendant, wall light, downlight, spotlights, led panel, table lamp, floor lamp
391116 Outdoor and garden lights | outdoor light, garden light, garden lights, floodlight, street light, solar light, security light, path light
391120 Torches and work lights | torch, torches, flashlight, headlamp, head torch, work light, lantern
3912 Electrical installation parts | switch, socket, plug, fuse, breaker, circuit breaker, junction box, extension lead, extension cord, outlet, relay
391214 Plugs, sockets and connectors | plug, plugs, socket, sockets, power outlet, connector, terminal, adapter, travel adapter, wago
391216 Fuses and circuit breakers | fuse, fuses, circuit breaker, breaker, rcd, mcb, rcbo, surge protector, fuse box, consumer unit
391222 Light switches | switch, switches, light switch, dimmer, wall switch, toggle switch, smart switch
3913 Cable trays and conduit | conduit, cable tray, trunking, cable clips, cable management, grommet, cable gland
4010 Heating, cooling and ventilation | heating, heater, hvac, air conditioning, air conditioner, ventilation, fan, heat pump, boiler, radiator, stove, fireplace
401015 Ventilation and extractors | extractor fan, exhaust fan, vent, duct, ducting, air vent, mvhr, cooker hood
401016 Fans and air movers | fan, fans, ceiling fan, desk fan, pedestal fan, blower, air circulator
401017 Air conditioning and cooling | air conditioner, air conditioning, ac, aircon, cooler, chiller, split unit, evaporative cooler, portable ac
401018 Heaters, radiators, heat pumps | heater, heaters, radiator, radiators, heat pump, underfloor heating, space heater, furnace, thermostat, trv
401020 Central heating boilers | boiler, boilers, gas boiler, combi boiler, oil boiler, water heater, immersion heater
401021 Stoves and fireplaces | fireplace, fireplaces, wood stove, log burner, wood burner, stove, chimney, pellet stove, fire grate, flue
4014 Valves, tanks and fluid fittings | valve, valves, ball valve, tank, water tank, regulator, hose fitting, gas regulator, water butt
401416 Valves of all kinds | valve, valves, ball valve, gate valve, check valve, solenoid valve, safety valve, float valve, butterfly valve
4015 Pumps and compressors | pump, pumps, water pump, submersible pump, compressor, air compressor, sump pump, well pump
401515 Water and fluid pumps | pump, pumps, water pump, submersible pump, sump pump, well pump, pool pump, circulator pump, booster pump
401516 Compressors for air and gas | compressor, compressors, air compressor
4016 Filters and water purifiers | filter, filters, water filter, air filter, purifier, water softener, reverse osmosis, strainer
4017 Pipes and fittings | pipe, pipes, piping, fitting, fittings, elbow, tee, flange, pvc pipe, copper pipe
401715 Pipe for buildings | pvc pipe, copper pipe, plastic pipe, drain pipe, water pipe, waste pipe, mdpe pipe
4018 Tubes and hose | tube, tubing, hose, hoses, silicone tube, push fit, pex, flexible hose
4110 Lab instruments and equipment | laboratory, lab, microscope, centrifuge, incubator, fume hood, lab equipment, autoclave, pipette, glassware
4111 Measuring and testing instruments | meter, measuring, scale, scales, thermometer, multimeter, gauge, sensor, binoculars, telescope, tester, caliper
411115 Scales and weighing | scale, scales, weighing scale, kitchen scale, balance, bathroom scale, load cell, jewellery scale
411117 Microscopes, binoculars, telescopes | microscope, binoculars, telescope, magnifier, magnifying glass, loupe, spotting scope, night vision
411122 Thermometers | thermometer, thermometers, temperature sensor, thermal camera, infrared thermometer, thermocouple, meat thermometer
411136 Multimeters and electrical testers | multimeter, voltmeter, voltage tester, clamp meter, oscilloscope, insulation tester, pat tester
411142 Surveying instruments | theodolite, total station, surveying, gnss rover, level staff, measuring wheel
411144 Weather instruments | weather station, barometer, rain gauge, anemometer, hygrometer
4212 Vet clinic equipment | veterinary equipment, vet supplies, animal clinic, vet instruments
4213 Medical clothing and textiles | scrubs, medical gloves, surgical mask, surgical gown, face mask, examination gloves, nitrile gloves
4214 Patient care supplies | syringe, needle, bedpan, compression stockings, hot water bottle, hearing aid, glasses, cotton balls
421426 Syringes | syringe, syringes, insulin syringe, oral syringe
421429 Glasses and contact lenses | glasses, spectacles, eyeglasses, reading glasses, contact lenses, lenses, frames, optician, prescription glasses
4215 Dental equipment | dental, dental chair, dental instruments, orthodontic, braces, impression material, dental supplies
4218 Patient checks and monitors | blood pressure monitor, stethoscope, pulse oximeter, otoscope, ecg, medical thermometer, glucose meter
4219 Hospital beds and clinic furniture | hospital bed, medical cart, stretcher, examination table, iv stand, treatment couch
4221 Mobility and daily living aids | wheelchair, walker, walking frame, rollator, crutches, walking stick, mobility scooter, grab bar, stairlift, commode
4224 Braces, supports and prosthetics | brace, knee brace, back support, splint, prosthesis, orthotic, orthotics, insoles, sling, kinesio tape
4229 Surgical instruments and supplies | scalpel, surgical, forceps, surgical gloves, surgical instruments, retractor, surgical drapes
4231 Bandages and wound care | bandage, bandages, plaster, plasters, band aid, dressing, gauze, first aid, wound, sutures, first aid kit
423115 Plasters, gauze and dressings | bandage, bandages, plasters, band aid, gauze, dressing, dressings, adhesive bandage, compress, blister plaster
4319 Phones and accessories | phone, phones, mobile phone, smartphone, cell phone, iphone, android, phone case, headset, walkie talkie
431915 Mobile and desk phones | phone, mobile phone, smartphone, smartphones, cell phone, iphone, android phone, cordless phone, landline, pager, satellite phone, walkie talkie
431916 Phone cases, chargers, headsets | phone case, screen protector, charger, phone charger, headset, earbuds, car mount, usb cable, power bank, phone holder
4320 Computer parts | computer parts, motherboard, cpu, processor, graphics card, gpu, ram, memory, ssd, hard drive, usb stick
432015 Motherboards, processors, cards | motherboard, cpu, processor, graphics card, gpu, ram, memory module, network card, sound card
432018 Hard drives and SSDs | hard drive, hard disk, hdd, ssd, nvme, external drive, disk drive
432020 USB sticks, memory cards, discs | usb stick, usb drive, flash drive, memory card, sd card, microsd, dvd, cd, blank disc, pendrive
4321 Computers, screens and printers | computer, computers, pc, laptop, desktop, monitor, printer, keyboard, mouse, tablet, server, raspberry pi
432115 Laptops, desktops and tablets | computer, laptop, laptops, notebook computer, desktop, pc, tablet, ipad, macbook, server, mini pc, chromebook
432116 Docks, bags and computer extras | laptop bag, docking station, dock, usb hub, laptop stand, cooling pad, kvm, webcam
432117 Keyboards and mice | keyboard, keyboards, mouse, mice, trackpad, graphics tablet, scanner, barcode scanner, joystick, gamepad, stylus
432119 Monitors and screens | monitor, monitors, screen, display, lcd, touchscreen, computer screen, portable monitor
432121 Printers | printer, printers, laser printer, inkjet, label printer, photo printer, receipt printer, multifunction printer
4322 Network gear: routers, switches | router, routers, network switch, modem, wifi, access point, firewall, network, ethernet, mesh wifi, voip phone
432225 Firewalls and network security boxes | firewall, vpn appliance, utm, intrusion detection
432226 Routers, switches and modems | router, network switch, modem, access point, wifi, mesh, repeater, ethernet switch, wifi extender
4323 Software and apps | software, app, apps, program, licence, license, application, plugin, software licence
432315 Business software | crm, pos software, point of sale, booking software, inventory software, helpdesk software, project management software
432316 Accounting and ERP software | accounting software, erp, invoicing software, bookkeeping software, payroll software
432320 Games for PC and console | video game, video games, pc game, console game, gaming, computer game
432324 Developer tools | ide, compiler, sdk, developer tools, programming tools, devops tools, code editor
432332 Antivirus and security software | antivirus, anti virus, security software, password manager, vpn, encryption software, malware protection
4410 Copiers, shredders and toner | copier, photocopier, shredder, laminator, calculator, toner, ink cartridge, label maker, binding machine, cash register
441016 Shredders and paper machines | shredder, paper shredder, guillotine, paper cutter, folding machine, paper trimmer
441018 Calculators | calculator, calculators, scientific calculator, adding machine
441031 Toner and ink cartridges | toner, ink, ink cartridge, cartridge, cartridges, printer ink, refill, drum unit
4411 Desk organisers and boards | desk organiser, desk organizer, whiteboard, notice board, corkboard, calendar, planner, cash box
441119 Whiteboards and noticeboards | whiteboard, blackboard, chalkboard, notice board, corkboard, flipchart, pinboard
441120 Planners and calendars | planner, diary, calendar, agenda, wall planner, organizer
4412 Stationery and desk supplies | stationery, pen, pens, pencil, pencils, stapler, paper clips, envelope, envelopes, folder, binder, office supplies
441215 Envelopes and mailing supplies | envelope, envelopes, padded envelope, mailer, mailing bag, shipping labels
441216 Desk supplies: staplers, scissors | stapler, staples, scissors, hole punch, tape dispenser, ruler, eraser, rubber, sharpener, desk tidy
441217 Pens and pencils | pen, pens, pencil, pencils, ballpoint, marker, markers, highlighter, fountain pen, felt tip
441220 Files, binders and dividers | folder, folders, binder, binders, ring binder, file folder, document wallet, dividers, archive box
441221 Clips, pins and rubber bands | paper clip, paper clips, bulldog clip, binder clip, rubber band, push pin, thumbtack, drawing pin
4510 Printing presses and print shop gear | printing press, offset press, screen printing, heat press, risograph, plotter, vinyl cutter
4511 Projectors, speakers, video calls | projector, pa system, microphone, mic, mixer, amplifier, video conference, conference camera, lectern
451116 Projectors and screens | projector, projectors, beamer, projection screen, overhead projector
451117 Microphones, mixers and PA | microphone, mic, mixer, mixing desk, amplifier, pa system, pa speaker, audio interface, recorder
451119 Video conference gear | video conference, conference camera, speakerphone, conference phone, meeting room camera
4512 Cameras and photo gear | camera, cameras, dslr, mirrorless, lens, lenses, tripod, video camera, camcorder, action camera, gopro, flash
451215 Photo and video cameras | camera, cameras, dslr, mirrorless, camcorder, video camera, action camera, film camera, instant camera, dashcam
451216 Lenses, tripods and camera bags | lens, lenses, tripod, camera bag, camera flash, gimbal, lens hood, camera strap
4617 Locks, cameras and alarms | lock, locks, padlock, cctv, security camera, alarm, burglar alarm, safe, intercom, video doorbell
461715 Locks and safes | lock, locks, padlock, door lock, smart lock, safe, safes, key, keys, deadbolt, lockbox, bike lock
461716 CCTV and alarm systems | cctv, security camera, ip camera, alarm, burglar alarm, motion sensor, intercom, video doorbell, metal detector
4618 Protective clothing and PPE | ppe, safety, helmet, hard hat, safety glasses, work gloves, hi vis, ear defenders, respirator, safety boots, harness
461815 Hi vis and protective clothing | hi vis, high visibility, safety vest, protective clothing, work gloves, apron, chainsaw trousers
461816 Protective work footwear | safety boots, steel toe, work boots, safety shoes
461817 Helmets and face shields | helmet, hard hat, face shield, welding helmet, bump cap, visor
461820 Masks and respirators | mask, masks, respirator, ffp2, ffp3, n95, dust mask, gas mask
4619 Fire safety | fire extinguisher, extinguisher, smoke alarm, smoke detector, fire blanket, fire alarm, hose reel
461915 Smoke alarms and fire prevention | smoke alarm, smoke detector, heat detector, co detector, carbon monoxide alarm, fire alarm, fire retardant
461916 Extinguishers and fire kit | fire extinguisher, extinguisher, fire blanket, fire hose, hose reel, fire bucket
4710 Water treatment and drains | septic tank, sewage, wastewater, water treatment, chlorine, pool chemicals, grease trap
4711 Commercial laundry machines | commercial washer, laundry machine, industrial dryer, ironing press, dry cleaning machine
4712 Cleaning machines and bins | vacuum cleaner, vacuum, hoover, floor scrubber, pressure washer, steam cleaner, carpet cleaner, bin, trash can, wheelie bin, cleaning cart
471216 Floor scrubbers and polishers | floor scrubber, floor polisher, scrubber dryer, floor buffer
471217 Bins and waste containers | bin, bins, trash can, rubbish bin, wheelie bin, dustbin, recycling bin, bin bags, garbage bags, bin liners
471218 Vacuums, pressure washers, steamers | vacuum, vacuum cleaner, hoover, pressure washer, jet wash, steam cleaner, carpet cleaner, wet vac, robot vacuum
4713 Cleaning products and tools | cleaning products, detergent, soap, bleach, disinfectant, mop, broom, sponge, cloth, wipes, toilet cleaner, dish soap
471315 Cloths, sponges and wipes | cloth, cloths, microfibre, microfiber, rag, rags, wipes, sponge, sponges, scourer, chamois
471316 Sweeping and mopping tools | mop, mops, broom, brooms, brush, scrubbing brush, dustpan, mop bucket, squeegee
471317 Washroom supplies | hand soap, soap dispenser, paper towel dispenser, air freshener, toilet brush, hand dryer, sanitary bin
471318 Detergents and disinfectants | detergent, all purpose cleaner, disinfectant, bleach, washing up liquid, glass cleaner, degreaser, laundry detergent, sanitiser, sanitizer, hand sanitiser
4810 Catering and restaurant kitchen gear | commercial kitchen, catering equipment, restaurant equipment, commercial oven, fryer, deep fryer, grill, espresso machine, bain marie
481015 Commercial ovens, grills, fryers | commercial oven, pizza oven, fryer, deep fryer, griddle, grill, salamander, combi oven, food warmer
481016 Mixers, slicers, food prep machines | stand mixer, food processor, slicer, meat slicer, blender, dough mixer, vacuum sealer, mincer
481017 Coffee machines and drink dispensers | espresso machine, coffee machine, coffee maker, beer tap, drinks dispenser, water dispenser, soda fountain, ice machine
481019 Plates, cups, serving ware for trade | serving tray, chafing dish, tableware, crockery, catering plates, catering cutlery
481020 Restaurant tables and chairs | restaurant chairs, restaurant tables, bar stools, booth seating, cafe furniture
4811 Vending and ticket machines | vending machine, vending, snack machine, drinks machine, ticket machine, kiosk, change machine
4910 Trophies, medals, collectibles | trophy, trophies, medal, medals, award, plaque, collectible, collectibles, coin collection, stamp collection
4912 Camping gear | camping, tent, tents, sleeping bag, camping stove, hiking, sleeping mat, camping chair, cool box, hammock
491215 Tents, sleeping bags and stoves | tent, tents, sleeping bag, sleeping mat, camping stove, hammock, cool box, compass, bivvy
491216 Camping chairs and tables | camping chair, folding chair, camping table, camp bed, cot
4913 Angling and hunting gear | fishing, fishing rod, reel, fishing line, lure, bait, tackle, hunting, decoy, hunting knife
491315 Fishing rods, reels and tackle | fishing rod, rod, reel, fishing line, lure, lures, fishing hooks, bait, tackle, fly fishing, landing net
4914 Water sports gear | surf, surfboard, paddle board, sup, wetsuit, swimming, snorkel, diving, scuba, life jacket, goggles
491415 Diving and snorkel gear | scuba, diving, snorkel, diving mask, fins, flippers, wetsuit, dive regulator, dive computer
491416 Surf, swim and paddle | surfboard, surf, paddle board, sup, bodyboard, swim goggles, goggles, kickboard, life jacket, buoyancy aid
4915 Ski, snowboard and skates | ski, skis, skiing, snowboard, ski boots, ski poles, sledge, sled, ice skates, skates, hockey stick
4916 Ball, field and racket sports | ball, balls, football, soccer ball, basketball, volleyball, tennis, racket, racquet, golf, goal, net
491615 Football, baseball and hockey kit | football, soccer ball, rugby ball, baseball, baseball bat, softball, field hockey, lacrosse, shin pads, goal posts
491616 Tennis, badminton, basketball | tennis, tennis racket, tennis balls, racket, racquet, badminton, shuttlecock, squash, basketball, volleyball, padel
4917 Gym mats, boxing and gymnastics | boxing gloves, punching bag, boxing, gymnastics, gym mat, trampoline, martial arts
4918 Darts, table games and billiards | darts, dartboard, billiards, pool table, snooker, table tennis, ping pong, foosball, archery, bowling
4920 Home gym and fitness kit | fitness, gym, treadmill, exercise bike, rowing machine, dumbbell, dumbbells, kettlebell, weights, yoga mat, resistance band, bench
492015 Treadmills, bikes and rowers | treadmill, exercise bike, spin bike, rowing machine, rower, elliptical, cross trainer, stepper, skipping rope
492016 Weights and strength kit | dumbbell, dumbbells, barbell, kettlebell, weights, weight plates, weight bench, resistance band, pull up bar, squat rack
4924 Playground, pools and spas | playground, swing, slide, climbing frame, sandpit, swimming pool, pool, hot tub, jacuzzi, sauna, spa
5010 Edible nuts and seeds | nuts, almonds, walnuts, cashews, hazelnuts, pistachios, seeds, sunflower seeds, pumpkin seeds, chia, sesame, pecans
5011 Meat, chicken and sausages | meat, beef, pork, lamb, chicken, poultry, sausage, sausages, ham, bacon, mince, steak
501115 Fresh and frozen meat cuts | beef, pork, lamb, chicken, turkey, steak, mince, minced meat, chicken breast, veal, venison, game meat
501120 Sausages, ham and cured meat | sausage, sausages, ham, bacon, salami, chorizo, cured meat, deli meat, jerky, pate, hot dog, prosciutto
5012 Fish and seafood | fish, seafood, salmon, tuna, cod, shrimp, prawns, mussels, oysters, crab, lobster, squid
501215 Fish for eating | fish, salmon, tuna, cod, trout, sardines, mackerel, herring, hake, sea bass, anchovies, smoked salmon
501216 Prawns, mussels and other shellfish | shellfish, shrimp, prawns, mussels, oysters, clams, crab, lobster, scallops, crayfish
5013 Milk, cheese and eggs | dairy, milk, cheese, eggs, butter, yogurt, yoghurt, cream, kefir
501316 Eggs | egg, eggs, free range eggs, duck eggs, quail eggs, organic eggs
501317 Milk, butter, cream and yogurt | milk, butter, cream, yogurt, yoghurt, kefir, buttermilk, ghee, milk powder, raw milk
501318 Cheese of all kinds | cheese, cheeses, cheddar, mozzarella, parmesan, feta, goat cheese, brie, gouda, cream cheese, halloumi
5015 Cooking oils and fats | oil, cooking oil, olive oil, sunflower oil, rapeseed oil, coconut oil, lard, margarine, frying oil, extra virgin
501515 Olive and vegetable oils | olive oil, extra virgin, sunflower oil, rapeseed oil, canola oil, coconut oil, sesame oil, avocado oil, vegetable oil, margarine
5016 Sugar, chocolate and sweets | sugar, chocolate, sweets, candy, honey, syrup, sweetener, confectionery, cocoa, marzipan, maple syrup
501615 Chocolate, sugar and honey | chocolate, cocoa, sugar, honey, maple syrup, syrup, sweetener, stevia, cane sugar, brown sugar, molasses, agave
501618 Sweets and candy | sweets, candy, candies, lollipop, gummies, toffee, fudge, marshmallow, chewing gum, liquorice, licorice, nougat
5017 Spices, sauces and condiments | spice, spices, herbs, salt, pepper, sauce, sauces, ketchup, mustard, vinegar, pickles, condiments
501715 Spices and dried herbs | spice, spices, dried herbs, pepper, salt, paprika, cinnamon, saffron, curry powder, vanilla, oregano, chilli
501717 Vinegar, balsamic and cooking wine | vinegar, balsamic, apple cider vinegar, cooking wine, mirin, sherry vinegar
501718 Ketchup, mustard, mayo, sauces | sauce, sauces, ketchup, mustard, mayonnaise, mayo, hot sauce, pesto, salad dressing, salsa, soy sauce, hummus
501719 Pickles and olives | pickles, pickled, olives, gherkins, capers, sauerkraut, kimchi, relish
5018 Bread, cakes and pastries | bread, bakery, cake, cakes, pastry, pastries, biscuits, cookies, croissant, buns, baked goods, sourdough
501817 Baking ingredients and mixes | baking mix, yeast, baking powder, cake mix, sprinkles, baking soda, icing, fondant, bread mix
501819 Loaves, rolls, crackers, cookies | bread, loaf, sourdough, rolls, buns, baguette, biscuits, cookies, crackers, rye bread, gluten free bread, flatbread
501820 Cakes, tarts and sweet pastry | cake, cakes, birthday cake, wedding cake, pastry, pastries, croissant, pie, tart, cupcakes, donuts, muffins
5019 Ready meals and preserved food | ready meal, ready meals, soup, canned food, snacks, jam, pasta, noodles, baby food, sandwich, salad, crisps
501915 Soup, stock and stew | soup, soups, stock, broth, stew, bouillon, chili con carne
501921 Crisps and snacks | snacks, crisps, chips, popcorn, pretzels, nachos, trail mix, granola bar, snack bar
501924 Jam, marmalade and nut butter | jam, jams, marmalade, jelly, peanut butter, nut butter, chocolate spread, preserves, compote
501925 Sandwiches and wraps | sandwich, sandwiches, wrap, wraps, panini, sub, bagel
501927 Ready meals | ready meal, ready meals, meal prep, frozen meal, lunch box, meal kit
501929 Dry and fresh pasta, noodles | pasta, spaghetti, penne, noodles, ramen, lasagne, fresh pasta, rice noodles, gnocchi
501930 Baby food and formula | baby food, infant formula, formula milk, baby milk, baby puree, baby cereal
501932 Salads, ready made | salad, salads, coleslaw, potato salad, pasta salad
5020 Drinks | drinks, beverages, coffee, tea, wine, beer, juice, water, soft drinks, spirits, soda, kombucha
502017 Coffee beans and tea leaves | coffee, coffee beans, ground coffee, espresso, tea, green tea, herbal tea, matcha, coffee pods, instant coffee, decaf, tea bags
502022 Wine, beer and spirits | wine, beer, spirits, whisky, whiskey, vodka, gin, rum, cider, liqueur, craft beer, champagne
502023 Soft drinks, water and juice | soft drinks, soda, lemonade, water, mineral water, juice, smoothie, energy drink, kombucha, iced tea, cola
5021 Tobacco and smoking goods | tobacco, cigarettes, cigars, cigar, pipe tobacco, rolling papers, lighter, e cigarette, vape, snus
5022 Cereals, grains, pulses and flour | rice, flour, oats, cereal, grain, grains, lentils, beans, chickpeas, quinoa, couscous, muesli
502210 Beans, lentils and chickpeas | lentils, chickpeas, dried beans, beans, split peas, pulses, kidney beans, black beans, mung beans, fava beans
502211 Rice, wheat, maize and other grain | rice, wheat, maize, corn, barley, oats, rye, quinoa, millet, buckwheat, sorghum, grain
502212 Breakfast cereal and oat flakes | cereal, breakfast cereal, muesli, granola, oat flakes, porridge, cornflakes, rolled oats
502213 Flour and meal | flour, wheat flour, bread flour, semolina, cornmeal, rye flour, spelt flour, bran, polenta
5030 Fruit, fresh and whole | fruit, fruits, apples, bananas, oranges, berries, grapes, lemons, strawberries, pears, mangoes, cherries
5032 Dried fruit and raisins | dried fruit, raisins, sultanas, prunes, dried apricots, dried figs, dates, dried mango, dried cranberries
5034 Frozen berries and fruit | frozen fruit, frozen berries, frozen mango, smoothie mix
5036 Fruit in jars and tins | canned fruit, tinned fruit, fruit in syrup, canned peaches, jarred fruit
5040 Vegetables, fresh and whole | vegetables, veg, potatoes, tomatoes, onions, carrots, lettuce, peppers, cabbage, mushrooms, garlic, cucumbers
5044 Frozen veg and fries | frozen vegetables, frozen peas, frozen spinach, frozen veg, frozen fries
5046 Vegetables in tins and jars | canned vegetables, tinned tomatoes, canned beans, tinned vegetables, passata, canned corn
5050 Vitamins and supplements | vitamin, vitamins, supplement, supplements, protein powder, multivitamin, omega 3, fish oil, magnesium, zinc, probiotics, collagen
505015 Vitamin pills | vitamin d, vitamin c, multivitamin, b12, vitamin tablets
505017 Protein and sports nutrition | protein powder, whey, protein, creatine, mass gainer, protein bar, sports nutrition, bcaa
5131 Allergy tablets | antihistamine, allergy tablets, hay fever, cetirizine, loratadine
5138 Anti inflammatory painkillers | ibuprofen, aspirin, painkiller, painkillers, naproxen, diclofenac
5146 Herbal remedies | herbal remedy, herbal remedies, herbal medicine, tincture, medicinal herbs
5147 Antiseptics for skin and wounds | antiseptic, iodine, alcohol wipes, wound spray, chlorhexidine
5210 Carpets, rugs and mats | rug, rugs, carpet, carpets, mat, mats, doormat, runner, bath mat
5212 Bedding, towels and table linen | bedding, sheets, bed sheets, duvet, duvet cover, pillow, pillowcase, blanket, towel, towels, tablecloth, tea towel
521215 Sheets, duvets and pillows | bedding, sheets, bed sheets, duvet, quilt, duvet cover, pillow, pillows, pillowcase, blanket, throw, mattress protector
521217 Bath and hand towels | towel, towels, bath towel, hand towel, beach towel, bathrobe
5213 Curtains and blinds | curtain, curtains, blinds, blind, roller blind, shutters, curtain rail, curtain pole, drapes, net curtains
5214 Home appliances | appliance, appliances, fridge, freezer, washing machine, dryer, dishwasher, oven, microwave, kettle, toaster, sewing machine
521415 Kitchen appliances | fridge, refrigerator, freezer, oven, cooker, microwave, dishwasher, kettle, toaster, blender, coffee maker, air fryer
521416 Washing machines and dryers | washing machine, washer, tumble dryer, dryer, iron, steam iron, ironing board, clothes airer, laundry basket
521417 Hair dryers and bathroom appliances | hair dryer, hairdryer, hair straightener, curling iron, electric shaver, shaver, electric toothbrush, epilator
5215 Pots, pans and kitchen tools | cookware, pots, pans, frying pan, knives, cutlery, plates, mugs, utensils, baking tray, kitchenware
521516 Kitchen utensils | utensils, spatula, ladle, whisk, peeler, grater, can opener, chopping board, kitchen knife, knife, knives, colander
521517 Cutlery | cutlery, flatware, fork, forks, spoon, spoons, knife set, silverware, chopsticks
521518 Pots and pans | pot, pots, pan, pans, frying pan, saucepan, wok, casserole, dutch oven, pressure cooker, skillet
521519 Baking tins and trays | baking tray, baking tin, cake tin, muffin tin, loaf tin, baking dish, rolling pin, cooling rack
521520 Plates, bowls and food storage | plate, plates, bowl, bowls, dinner set, serving dish, tupperware, food container, lunchbox, platter
521521 Mugs, cups and glasses | mug, mugs, cup, cups, glass, glasses, wine glasses, tumbler, water bottle, flask, thermos, teapot
5216 TV, audio and home electronics | tv, television, speaker, speakers, headphones, radio, hifi, soundbar, stereo, earbuds, game console, smart speaker
521615 TVs, speakers and headphones | tv, television, smart tv, speaker, bluetooth speaker, headphones, earphones, radio, soundbar, turntable, record player, game console
521616 Cables, remotes and TV mounts | hdmi cable, remote, remote control, tv mount, tv bracket, antenna, aerial, speaker stand
5217 Wallpaper and wall decor | wallpaper, wall sticker, wall decal, wall art, mural
5310 Clothes and garments | clothes, clothing, shirt, shirts, trousers, jeans, dress, jacket, coat, sweater, t shirt, underwear
531015 Trousers, jeans and shorts | trousers, pants, jeans, shorts, chinos, leggings, joggers, slacks, cargo pants
531016 Shirts, blouses and tops | shirt, shirts, blouse, blouses, top, tops, polo shirt, button down, tunic
531017 Jumpers and cardigans | sweater, sweaters, jumper, jumpers, pullover, cardigan, hoodie, sweatshirt, fleece, knitwear
531018 Jackets, coats and raincoats | coat, coats, jacket, jackets, raincoat, parka, puffer, blazer, anorak, winter coat, windbreaker
531020 Dresses, skirts and gowns | dress, dresses, skirt, skirts, gown, evening dress, sari, kimono, wedding dress, sundress
531023 Underwear and bras | underwear, bra, bras, boxers, briefs, knickers, panties, lingerie, undershirt
531024 Socks and tights | socks, sock, tights, stockings, pantyhose, knee socks
531025 Hats, scarves, belts and gloves | hat, hats, cap, caps, scarf, scarves, gloves, belt, belts, tie, beanie, umbrella
531026 Pyjamas and nightwear | pyjamas, pajamas, nightgown, nightie, bathrobe, robe, dressing gown, onesie
531027 Uniforms and workwear | uniform, uniforms, workwear, school uniform, chef jacket, work trousers
531028 Swimsuits and trunks | swimsuit, swimwear, bikini, swim trunks, swimming costume, board shorts, rash guard
531029 Sportswear | sportswear, activewear, gym wear, tracksuit, jersey, running shirt, yoga pants, cycling shorts, sports bra
531030 Tees and printed T shirts | t shirt, t shirts, tshirt, tshirts, tee, tees, printed t shirt, tank top
5311 Shoes and boots | shoes, shoe, boots, sneakers, trainers, sandals, slippers, heels, flip flops, loafers, footwear
531115 Ankle and knee boots, wellies | boots, boot, ankle boots, wellies, wellingtons, rain boots, hiking boots, chelsea boots, snow boots
531116 Everyday and dress shoes | shoes, shoe, heels, loafers, brogues, pumps, flats, oxfords, dress shoes, moccasins
531118 Sandals and flip flops | sandals, sandal, flip flops, sliders, espadrilles
531119 Trainers and sport shoes | trainers, sneakers, running shoes, sports shoes, football boots, cleats, tennis shoes
5312 Bags, suitcases and wallets | bag, bags, suitcase, luggage, handbag, backpack, rucksack, wallet, purse, tote, briefcase
531215 Suitcases and travel bags | suitcase, suitcases, luggage, trolley case, carry on, travel bag, duffel bag, holdall
531216 Handbags, purses and wallets | handbag, handbags, purse, wallet, tote bag, clutch, shoulder bag, backpack, rucksack, shopping bag
5313 Personal care and cosmetics | cosmetics, shampoo, soap, toothpaste, deodorant, makeup, skincare, perfume, lotion, razor, sunscreen, toothbrush
531315 Toothpaste and oral care | toothpaste, toothbrush, toothbrushes, floss, dental floss, mouthwash
531316 Soap, shampoo and skin care | soap, shampoo, conditioner, shower gel, body lotion, moisturiser, skincare, deodorant, perfume, makeup, sunscreen, nail polish
531317 Massage equipment | massage, massager, massage gun, massage chair, massage oil
531318 Tattoo supplies | tattoo, tattoo machine, tattoo ink, tattoo needles
5314 Haberdashery and sewing notions | sewing, buttons, zip, zipper, zippers, velcro, sewing needles, pins, sewing kit, ribbon, elastic
5410 Jewellery, real and costume | jewellery, jewelry, ring, rings, necklace, earrings, bracelet, pendant, brooch, gold, silver
541015 Gold and silver jewellery | gold ring, silver necklace, diamond ring, engagement ring, wedding ring, earrings, gold, silver, platinum, bracelet
541016 Costume jewellery | costume jewellery, costume jewelry, fashion jewelry, bijoux, beaded bracelet, statement necklace
541017 Jewellery making supplies | beads, jewellery making, jewelry making, findings, clasps, jump rings, jewelry wire, charms
5411 Watches and clocks | watch, watches, wristwatch, smartwatch, clock, clocks, wall clock, alarm clock, watch strap
541115 Wristwatches | watch, watches, wristwatch, smartwatch, chronograph, pocket watch, dive watch
541116 Wall and alarm clocks | clock, clocks, wall clock, alarm clock, cuckoo clock, grandfather clock
5412 Gemstones and pearls | gem, gems, gemstone, diamond, diamonds, ruby, sapphire, emerald, pearl, pearls, amethyst, crystal
5510 Books, magazines, newspapers | book, books, magazine, magazines, newspaper, comic, comics, textbook, novel, map, maps, sheet music
551015 Printed books and periodicals | book, books, paperback, hardcover, novel, textbook, cookbook, comic, magazine, newspaper, atlas, children's book
5511 Ebooks, audiobooks, digital media | ebook, ebooks, audiobook, audiobooks, digital download, music download, mp3, pdf, epub
551115 Ebooks, music and audio files | ebook, ebooks, audiobook, podcast, music download, album, mp3, digital magazine, epub, pdf guide
5512 Signs, labels and tags | sign, signs, signage, label, labels, sticker, stickers, tag, tags, name badge, banner, nameplate
551216 Labels and stickers | label, labels, sticker, stickers, barcode labels, address labels, price labels, vinyl stickers
551217 Signs and banners | sign, signs, banner, banners, shop sign, neon sign, a frame, roll up banner, signboard
551218 ID cards and badges | id card, badge, badges, name badge, lanyard, membership card, access card
5610 Home furniture | furniture, sofa, couch, bed, table, chair, chairs, wardrobe, dresser, bookcase, shelf, cabinet
561015 Sofas, beds, tables and chairs | sofa, sofas, couch, bed, beds, mattress, table, dining table, chair, wardrobe, chest of drawers, bookcase
561016 Garden furniture | garden furniture, patio set, outdoor chair, sun lounger, deck chair, parasol, garden bench, picnic table
561017 Office desks and chairs | desk, desks, office chair, filing cabinet, standing desk, office furniture, desk chair, ergonomic chair
561018 Baby furniture and gear | cot, crib, high chair, changing table, playpen, baby gate, bassinet, baby monitor
5611 Shop and business furniture | office furniture, reception desk, workstation, workbench, lockers, conference table, shop counter
561121 Seating for offices and venues | office chair, stacking chairs, bench, stools, waiting room chairs
5613 Shop displays and shelving | shop display, display stand, shop shelving, mannequin, clothing rack, display case, showcase
5614 Home decor and ornaments | decor, decoration, ornament, ornaments, vase, vases, figurine, candle holder, mirror, wall decor
6010 Teaching aids and materials | teaching aids, educational toys, flashcards, globe, learning materials, montessori, worksheets, classroom posters
6012 Arts and crafts supplies | art supplies, craft, crafts, paint, canvas, brushes, sketchbook, crayons, clay, beads, knitting, scrapbooking
601210 Art works | art, artwork, painting, paintings, print, prints, poster, sculpture, original art, photo print, canvas art
601212 Artist paints and mediums | acrylic paint, oil paint, watercolour, watercolor, gouache, artist paint, paint set, artist brushes, easel
601214 Picture frames | frame, frames, picture frame, photo frame, framing, mount board
601215 Pencils, pastels, sketch tools | sketching, drawing pencils, charcoal, pastels, sketchbook, crayons, colored pencils, coloured pencils, fineliner
601220 Sewing, knitting and weaving | sewing machine, knitting needles, crochet hook, loom, embroidery, cross stitch, quilting, needlework
601221 Supplies for making candles | candle making, wick, wicks, candle wax, candle moulds, candle molds
601229 Beads and beading | beads, bead, beading, seed beads, glass beads
601243 Clay, modelling and pottery | clay, polymer clay, modelling clay, play dough, pottery, kiln, ceramics, pottery wheel, glaze, air dry clay
6013 Instruments for making music | instrument, instruments, guitar, piano, keyboard, drums, violin, ukulele, flute, saxophone, trumpet, music
601310 Pianos and keyboards | piano, pianos, keyboard, digital piano, synthesizer, synth, organ, accordion, midi keyboard
601311 Trumpets, trombones, brass | trumpet, trombone, tuba, french horn, cornet, euphonium, brass
601312 Flutes, clarinets, saxophones | flute, clarinet, saxophone, sax, oboe, bassoon, recorder, harmonica
601313 Guitars, violins and strings | guitar, guitars, electric guitar, acoustic guitar, bass guitar, violin, cello, ukulele, harp, banjo, mandolin
601314 Drums and percussion | drum, drums, drum kit, cymbal, cymbals, cajon, djembe, xylophone, tambourine, percussion
601315 Strings, picks, cases and stands | guitar strings, strings, picks, plectrum, capo, tuner, music stand, instrument case, guitar amp, reeds
6014 Toys, games and play | toy, toys, game, games, board game, puzzle, doll, lego, teddy, playset, kids, children
601410 Dolls, plush, cars and other toys | toy, toys, doll, dolls, teddy, plush, soft toy, toy car, action figure, kite, rc car, baby toy
601411 Board games, cards and puzzles | board game, board games, card game, cards, playing cards, puzzle, jigsaw, chess, dice, tabletop game, trading cards
601412 Outdoor play gear | swing, slide, trampoline, kids scooter, bouncy castle, sandpit, playhouse, balance bike, ride on
601413 Building blocks and bricks | lego, building blocks, blocks, construction toy, duplo, magnetic tiles
7010 Fish farming and fishery services | fish farming, aquaculture, fishery, fish hatchery
7011 Gardening and landscaping services | gardening, gardener, landscaping, landscaper, lawn care, lawn mowing, tree pruning, hedge trimming, garden design, planting
701117 Garden and park upkeep | garden maintenance, gardener, lawn mowing, hedge trimming, park maintenance, orchard care, weeding, leaf clearing
7012 Livestock and pet services | animal care, pet sitting, dog walking, kennel, grooming, livestock care, vet, farm animals
701218 Pet grooming, sitting and kennels | pet sitting, pet sitter, dog walking, dog walker, pet grooming, dog grooming, kennel, cattery, pet boarding, dog training
701220 Veterinary care | vet, vets, veterinarian, veterinary, animal doctor, animal clinic
7014 Crop growing services | farming services, crop spraying, ploughing, harvesting, seeding, contract farming, agronomy
7015 Forestry and tree services | forestry, tree felling, tree surgeon, arborist, logging, woodland management, tree planting
7210 Building repair and maintenance | repair, repairs, maintenance, handyman, odd jobs, locksmith, pest control, building maintenance, property maintenance
721015 Handyman and building repairs | handyman, odd jobs, repairs, building repair, locksmith, home repair, maintenance, fix
721021 Pest control services | pest control, exterminator, rats, mice, termites, bed bugs, wasps, fumigation, cockroaches
7211 House building | house building, home builder, builder, builders, new house, extension, renovation, remodel, loft conversion
7212 Commercial building works | commercial construction, office fit out, warehouse construction, shop fitting, general contractor
7214 Roads, bridges and earthworks | road works, earthworks, excavation, groundworks, demolition, civil works, drainage
7215 Building trades | tradesman, trades, plumber, electrician, painter, carpenter, roofer, tiler, plasterer, bricklayer, glazier, hvac
721511 Plumbers | plumber, plumbers, plumbing, leak, drain, blocked drain, bathroom fitting, toilet repair, water heater
721512 Heating and air conditioning installers | heating engineer, air conditioning installation, heat pump installer, ac repair, boiler service, gas engineer
721513 Painters and decorators | painter, painters, decorator, decorators, painting, wallpapering, interior painting, exterior painting
721515 Electricians | electrician, electricians, electrical, rewiring, wiring, socket installation, lighting installation, ev charger installation
721517 Alarm and CCTV installers | alarm installation, cctv installation, security system, access control, fire alarm installation
721519 Bricklaying and stonework | bricklayer, mason, masonry, stonework, brickwork, stonemason, pointing, chimney repair
721520 Plasterers and drywall fitters | plasterer, plastering, drywall, skimming, rendering, partition wall
721521 Insulation fitting | insulation installation, loft insulation, wall insulation, soundproofing, cavity wall
721522 Tiling, marble and mosaic work | tiler, tiling, marble, mosaic, bathroom tiling, terrazzo
721523 Carpenters and joiners | carpenter, carpenters, joiner, joinery, carpentry, woodwork, cabinet maker, decking, kitchen fitter
721524 Fitting doors and windows | window fitter, door fitting, window installation, door installation, double glazing installation
721525 Floor fitting | floor fitter, flooring installation, laminate fitting, carpet fitting, floor sanding, parquet laying
721526 Roofers | roofer, roofers, roofing, roof repair, gutter repair, flat roof, leadwork
721527 Concrete work | concreting, driveway, foundations, concrete repair, patio laying
721530 Glaziers | glazier, glaziers, glazing, glass repair, mirror fitting, shower screen
721536 Interior fit out and renovation | renovation, remodel, interior design, kitchen fitting, bathroom renovation, refurbishment, fit out
721539 Site clearance and groundwork | site clearance, demolition, excavation, groundwork, land clearing
7313 Food processing services | co packing, contract bakery, meat processing, private label food, brewing service, food processing
7314 Textile and garment making | garment manufacturing, sewing service, embroidery service, textile printing, private label clothing, cut and sew
7315 Assembly, packing and contract work | contract manufacturing, assembly, packaging service, co packing, 3d printing service, prototyping, oem, kitting
731516 Packing and repacking services | packaging service, kitting, labelling service, repacking, gift wrapping, shrink wrapping
7318 Machining and welding jobs | machining, cnc machining, welding, fabrication, laser cutting, metalwork, powder coating, turning, milling, sheet metal work
731810 CNC machining and turning | cnc, cnc machining, turning, milling, lathe work, laser cutting, waterjet, engraving
731811 Powder coating and plating | powder coating, plating, galvanising, anodising, chrome plating, metal coating
731819 Welding and soldering work | welding, welder, fabrication, soldering, brazing, metal repair, mig welding, tig welding
7611 Cleaning services | cleaning, cleaner, cleaners, janitor, house cleaning, office cleaning, window cleaning, carpet cleaning, deep clean, end of tenancy
761115 Office and home cleaning | office cleaning, house cleaning, home cleaning, cleaner, cleaning lady, maid, deep clean, end of tenancy, janitorial, commercial cleaning
761116 Window, carpet and facade cleaning | window cleaning, window cleaner, carpet cleaning, gutter cleaning, facade cleaning, upholstery cleaning, chimney sweep, duct cleaning
761118 Car wash and vehicle cleaning | car wash, car valet, valeting, detailing, car cleaning, vehicle cleaning
7612 Rubbish removal and recycling | waste, rubbish removal, junk removal, recycling, skip hire, waste collection, garbage collection, house clearance, scrap collection
761215 Waste collection | waste collection, rubbish collection, garbage pickup, skip hire, dumpster, junk removal, bin service
761223 Recycling | recycling, recycle, e waste recycling, scrap metal recycling, paper recycling, battery recycling
7710 Environmental consulting | environmental consultant, sustainability, carbon footprint, esg, environmental audit, environmental impact
7810 Freight, courier and post | freight, shipping, courier, delivery, parcel, post, cargo, haulage, trucking, air freight, sea freight
781015 Air freight | air freight, air cargo, airfreight
781017 Sea freight | sea freight, ocean freight, container shipping, ferry freight
781018 Road haulage and removals | haulage, trucking, road freight, lorry, van delivery, removals, man with a van, house removals, moving, movers
781022 Couriers and parcel delivery | courier, couriers, parcel, parcels, parcel delivery, delivery, express delivery, same day delivery, postal, letters, bike courier
7811 Moving people: taxis, buses, flights | taxi, cab, chauffeur, coach hire, shuttle, airport transfer, limousine, ride, ferry, flight, train
781118 Taxis, buses and chauffeurs | taxi, taxis, cab, chauffeur, minibus hire, coach hire, airport transfer, limousine, shuttle, driver
7812 Packing and loading services | packing service, packers, loading, unloading, pallet handling, crating
7813 Storage and warehousing | storage, warehouse, warehousing, self storage, storage unit, cold storage, pallet storage
781316 Self storage and general storage | self storage, storage unit, storage, warehouse space, box storage, document storage
7814 Shipping agents and logistics | logistics, freight forwarder, forwarding, customs broker, customs clearance, shipping agent, van rental, car rental, fulfilment
781415 Freight forwarding | freight forwarder, forwarding, customs broker, customs clearance, shipping agent, logistics broker
781420 Vehicle and van rental | car rental, car hire, van hire, van rental, truck rental, rent a car, car leasing, minibus rental, boat hire
781421 Logistics management | logistics, 3pl, fulfilment, fulfillment, supply chain, order fulfilment, dropshipping, last mile
7818 Vehicle repair and servicing | car repair, mechanic, garage, car service, oil change, tyre fitting, bodywork, bike repair, boat repair, vehicle maintenance
781815 Car mechanics and servicing | mechanic, car mechanic, garage, car repair, car service, oil change, mot, tyre fitting, brake repair, diagnostics, bike repair, motorbike repair
781816 Body shop and car paint | body shop, bodywork, dent repair, car paint, respray, panel beating, scratch repair
781821 EV charging services | ev charging, charging service, e mobility, charge point operator
8010 Business consulting | consulting, consultant, consultancy, business advice, strategy, management consulting, startup advice, business plan, project management, advisor
801015 Business and strategy consulting | business consultant, strategy, business plan, startup advice, management consulting, business advice, operations consulting, mentor
801016 Project managers | project management, project manager, scrum master, programme management, pmo
801018 Health and safety advice | health and safety, risk assessment, safety audit, safety officer, haccp
8011 HR and staffing | hr, human resources, recruitment, recruiter, staffing, temp agency, headhunter, hiring
801116 Temp staff agencies | temp, temps, temporary staff, temp agency, staffing agency, interim, contractor
801117 Recruitment and headhunting | recruitment, recruiter, headhunter, hiring, job placement, executive search, recruiting agency
8012 Lawyers and legal help | lawyer, lawyers, legal, attorney, solicitor, notary, contract, contracts, legal advice, law firm, barrister, paralegal
801216 Business and contract law | contract lawyer, business lawyer, company formation, contracts, corporate law, trademark, intellectual property, gdpr, terms and conditions
801218 Family law | divorce, family lawyer, custody, prenup, adoption, inheritance, will, wills, probate
8013 Estate agents and property management | real estate, estate agent, realtor, property management, letting agent, rental agency, property valuation, appraisal
801315 Letting and renting property | rent, rental, letting, to let, lease, apartment rental, room rental, office rental, holiday let, sublet
801316 Selling property | estate agent, realtor, property sale, house for sale, real estate agent, selling house, property listing
801318 Managing rented property | property management, property manager, building management, tenant management, holiday rental management
8014 Marketing and sales | marketing, sales, market research, promotion, seo, lead generation, trade show, email marketing, digital marketing, growth
801415 Market research and analysis | market research, survey, surveys, focus group, competitor analysis, market analysis, polling, user research
801416 Promotion, SEO and online marketing | seo, search engine optimisation, search engine optimization, sem, google ads, digital marketing, online marketing, lead generation, affiliate marketing, influencer marketing, email marketing
801417 Distribution and wholesale | distribution, distributor, wholesale, wholesaler, reseller, sales agent
801418 Mailing and mailshots | mailshot, direct mail, mailing, leaflet distribution, flyer distribution
801419 Trade fairs and exhibitions | trade show, trade fair, exhibition, expo, booth, stand design
8016 Office and admin support | admin, administration, virtual assistant, office support, data entry, secretary, receptionist, call answering, typing
801615 Virtual assistants and admin help | virtual assistant, va, admin support, data entry, secretary, personal assistant, scheduling, call answering, receptionist
8017 PR and communications | pr, public relations, press release, media relations, communications, social media, reputation, branding, sponsorship
801716 Social media and publicity | social media, social media manager, instagram, tiktok, influencer, publicity, community management, content marketing
801717 Brand building | branding, brand strategy, brand identity, reputation management, rebrand, naming, positioning
801718 Press and media relations | pr, public relations, press release, media relations, press office, journalist outreach
8110 Engineering and architecture | engineer, engineering, architect, architecture, structural engineer, civil engineer, surveyor, cad, technical drawing, mechanical engineer
811015 Civil and structural engineering | civil engineer, structural engineer, architect, architecture, architectural drawings, building plans, planning permission, structural calculations
811016 Mechanical design | mechanical engineer, product design, cad, machine design, prototype design
811017 Electronics and electrical design | electronics design, pcb design, electrical engineer, circuit design, embedded, firmware, iot
811031 Research and development | research and development, research, innovation, prototype, feasibility study
8111 IT, software and AI agent services | software, developer, programming, agent, agents, ai agent, ai, it support, web development, app development, automation
811115 Software development | software development, developer, software engineer, app development, web development, mobile app, backend, frontend, full stack, custom software, api, ai agent
811116 Programmers and coders | programmer, programming, coder, coding, freelance developer, python, javascript, scripting, bug fixing, code review
811117 IT consulting and business systems | it consulting, it consultant, erp implementation, crm setup, systems analysis, digital transformation, it strategy
811118 System and server admin | sysadmin, system administration, server admin, devops, linux admin, network admin, backup, cloud setup, monitoring
811120 Data, analytics and AI | data, data analysis, data entry, database, analytics, data science, machine learning, ai, ai model, data cleaning, dashboard, scraping
811121 Web hosting, domains, web design | web design, website, websites, web hosting, hosting, domain, domains, web developer, wordpress, online shop, isp, landing page
811122 Software support and upkeep | software support, bug fixes, updates, helpdesk, tech support, it support, patching, sla
811123 Computer and phone repair | computer repair, laptop repair, pc repair, phone repair, screen repair, data recovery, hardware support, printer repair, virus removal
8116 Cloud, email and telecom services | cloud, saas, email hosting, vpn service, cloud hosting, vps, telecom, voip, messaging, sms gateway, iaas, paas
811616 Email and messaging services | email, email hosting, mail server, messaging, sms, chat service, secure messaging
811620 Hosted software subscriptions | saas, cloud software, subscription software, web app, online tool, cloud app, ai agent, chatbot, api service
811622 Cloud servers and hosting | vps, cloud server, iaas, cloud hosting, virtual server, gpu cloud, object storage, cloud storage, dedicated server
8210 Ads and advertising agencies | advertising, ads, advert, ad agency, billboard, print ads, radio ads, tv ads, media buying, banner ads
821018 Ad agencies | ad agency, advertising agency, creative agency, ad campaign, media agency
821019 Media buying | media buying, ad placement, media planning, programmatic, ad space
8211 Writers, editors and translators | writing, writer, copywriting, copywriter, translation, translator, editing, proofreading, ghostwriter, content writing, technical writing, interpreter
821115 Technical and manual writing | technical writing, technical writer, manuals, documentation, user guide, api docs, instructions, white paper
821116 Content and copywriting | copywriting, copywriter, content writing, blog posts, articles, product descriptions, ghostwriting, speechwriting, newsletter, seo writing, cv writing
821117 Fiction, poetry and scripts | creative writing, fiction, poetry, poem, script, screenwriting, song lyrics, storytelling, novelist
821118 Editing, proofreading, translation | editing, editor, proofreading, proofreader, translation, translator, transcription, subtitles, localisation, localization, copy editing
821120 Spoken interpreting | interpreter, interpreting, interpretation, sign language, simultaneous interpreting, court interpreter
8212 Printing, publishing and copying | printing, print shop, business cards, flyers, leaflets, posters, photocopying, publishing, bookbinding, self publishing, large format print
821215 Print shops | printing, print shop, business cards, flyers, leaflets, brochures, posters, t shirt printing, large format, digital printing, banner printing
821218 Book and magazine publishers | publishing, publisher, self publishing, book publishing, isbn, print on demand
8213 Photography and filming | photographer, photography, photo shoot, video, videographer, filming, wedding photographer, product photography, drone filming, photo editing
821316 Photographers and videographers | photographer, photographers, videographer, cinematographer, photo shoot, wedding photographer, portrait, product photos, event photographer, drone footage, video production
8214 Graphic and visual design | design, designer, graphic design, graphic designer, logo, logo design, illustration, ui design, ux design, packaging design
821415 Design and illustration | illustration, illustrator, logo design, graphic designer, poster design, packaging design, book cover, character design, ui design, ux design, infographic, layout
821417 3D visuals and rendering | 3d rendering, 3d modelling, 3d modeling, 3d visualisation, architectural rendering, cgi, 3d animation, product render
8215 Musicians, actors, artists for hire | musician, band, dj, singer, actor, performer, entertainer, magician, artist, muralist, comedian
821515 Visual artists | artist, painter, muralist, portrait artist, sculptor, calligraphy, tattoo artist, caricature, art commission
821517 Musicians, DJs and actors | musician, musicians, band, dj, singer, actor, performer, dancer, entertainer, magician, comedian, live music
8216 Stage, set and costume work | set design, costume, props, stage design, film production, theatre production
8310 Water, power and gas supply | electricity, power supply, gas supply, water supply, utility, energy supplier
831019 Energy saving advice | energy audit, energy efficiency, energy saving, energy consultant, epc
8311 Phone, internet and TV services | internet, broadband, mobile plan, sim, phone line, fibre, fiber, tv subscription, isp, data plan, esim
8312 Libraries and information services | library, information service, archive, research service, news agency, database access
8411 Accountants, bookkeepers, tax help | accountant, accounting, bookkeeping, bookkeeper, tax return, taxes, payroll, audit, invoicing, vat return, annual accounts
841115 Bookkeeping and payroll | accountant, accounting, bookkeeping, bookkeeper, payroll, invoicing, annual accounts, financial statements, management accounts
841116 Auditors | audit, auditor, auditing, financial audit, internal audit, compliance audit
841118 Tax advice and returns | tax, taxes, tax return, tax advisor, tax consultant, vat, income tax, tax filing, tax planning
8412 Banks, payments and investing | bank, banking, payments, money transfer, investment, investing, financial advisor, mortgage, currency exchange, wealth management, brokerage
841217 Investment and financial advice | financial advisor, financial adviser, investment advice, wealth management, financial planning, retirement planning, portfolio
8413 Insurance and pensions | insurance, insurer, insurance broker, pension, pensions, life insurance, health insurance, car insurance, home insurance, liability insurance, travel insurance
8414 Credit and loans | loan, loans, credit, credit check, debt collection, microloan, financing, factoring
8510 General health care | health, healthcare, clinic, hospital, home care, nursing, care home, elderly care, health centre
8512 Doctors, dentists and therapists | doctor, gp, dentist, physiotherapist, physio, therapist, psychologist, nurse, pharmacist, specialist, medical
851215 General practitioners | doctor, gp, family doctor, general practitioner, physician, house call, telehealth, online doctor
851216 Specialist doctors | specialist, dermatologist, cardiologist, psychiatrist, gynaecologist, paediatrician, surgeon, orthopaedist
851217 Therapists and health specialists | psychologist, therapist, counsellor, counselor, psychotherapist, dietitian, nutritionist, podiatrist, midwife, optometrist
851219 Pharmacies | pharmacy, pharmacist, chemist, drugstore, prescription
851220 Dentists | dentist, dental, dental hygienist, orthodontist, teeth cleaning, teeth whitening, dental care
851221 Physiotherapy and rehab | physiotherapy, physiotherapist, physio, physical therapy, rehabilitation, rehab, sports injury, occupational therapy, speech therapy
8514 Alternative and natural medicine | alternative medicine, naturopath, homeopathy, herbalist, acupuncture, reiki, ayurveda, holistic, tcm
8515 Nutrition and diet advice | nutritionist, dietitian, diet plan, meal plan, nutrition advice, food safety, food testing
8610 Job and vocational training | training, vocational training, apprenticeship, workshop, certification, course, staff training, first aid course, forklift training, safety training
861017 Practical skills training | skills course, cooking class, barista course, hairdressing course, sewing class, trade course, craft workshop, vocational course
861018 Staff training | staff training, corporate training, team training, onboarding, soft skills, leadership training, compliance training
8611 Adult and online learning | online course, e learning, elearning, distance learning, adult education, evening class, language course, language lessons, mooc, webinar
861115 Online and distance courses | online course, online courses, e learning, elearning, distance learning, webinar, mooc, video course, online class, virtual classroom
861117 Language lessons | language lessons, language course, english lessons, spanish lessons, german lessons, french lessons, esl, tefl, conversation class, language tutor, language school
8612 Schools and universities | school, schools, university, college, kindergarten, nursery, preschool, academy, primary school, secondary school
8613 Lessons, tutoring and coaching | lessons, music lessons, driving lessons, art class, dance class, coaching, tutoring, tutor, exam preparation, swimming lessons, homework help
861315 Art classes | art class, painting class, drawing class, pottery class, photography course, art lessons
861316 Music, dance and drama lessons | music lessons, piano lessons, guitar lessons, singing lessons, voice coach, dance class, drama class, acting class, violin lessons, drum lessons
861317 Driving, flying and sailing lessons | driving lessons, driving school, driving instructor, flight school, flying lessons, sailing course, motorcycle lessons
861320 Business and executive coaching | coaching, coach, executive coaching, business coach, life coach, leadership coaching, mentoring, career coach
9010 Food out: restaurants, cafes, caterers | restaurant, cafe, coffee shop, bar, pub, catering, caterer, takeaway, food truck, private chef, dining
901015 Restaurants, cafes and bars | restaurant, restaurants, cafe, coffee shop, bar, pub, bistro, diner, pizzeria, tea room, wine bar
901016 Catering and banquets | catering, caterer, banquet, party food, wedding catering, buffet, private chef, event catering, party tent
901018 Takeaway and food delivery | takeaway, take away, takeout, food delivery, pizza delivery, meal delivery, food truck, street food, lunch delivery
9011 Hotels, lodging and venues | hotel, hotels, lodging, accommodation, b and b, bed and breakfast, guesthouse, hostel, holiday rental, venue, meeting room, campsite
901115 Places to stay: hotels and B&Bs | hotel, hotels, motel, inn, bnb, bed and breakfast, guesthouse, hostel, boutique hotel, lodge, room, rooms
901116 Meeting and event venues | venue, event venue, meeting room, conference room, conference centre, wedding venue, hall hire, coworking, party venue, banquet hall
901117 Campsites and huts | campsite, camping site, glamping, mountain hut, caravan park, rv park, cabin
9012 Travel agents and guides | travel agent, travel agency, tour, tours, tour guide, guide, holiday booking, trip planning, visa service, excursion
901215 Travel booking agencies | travel agent, travel agency, holiday booking, trip planning, package holiday, flight booking, cruise booking
901217 Tour guides and local guides | tour guide, guide, local guide, city tour, walking tour, mountain guide, fishing guide, safari guide, tours
9013 Concerts and live shows | concert, concerts, live music, theatre, theater, show, gig, play, opera, comedy show, dance show, festival
9015 Entertainment, events and attractions | entertainment, event, events, party, attraction, amusement park, escape room, nightclub, festival, fair, event planning, wedding planner
901515 Sights and visitor attractions | attraction, museum, zoo, aquarium, sightseeing, tourist, visitor centre
9110 Hair, beauty and wellness | hairdresser, haircut, barber, beauty, beautician, salon, spa, nails, manicure, makeup artist, massage, fitness
911015 Spa, gym and wellness | spa, gym, fitness, massage, sauna, wellness, yoga, pilates, personal trainer, fitness class, day spa
911016 Beauty: nails, skin, makeup | beauty, beautician, manicure, pedicure, nails, nail salon, facial, makeup artist, waxing, lashes, brows, tanning
911017 Hairdressers and barbers | hairdresser, hairdressers, haircut, barber, barbers, hair salon, hair stylist, hair colour, braids, hair extensions
911019 Tailors and stylists | tailor, tailoring, alterations, dressmaker, seamstress, stylist, personal shopper, image consultant
9111 Home help and personal services | laundry, dry cleaning, babysitting, nanny, childcare, housekeeper, elderly care, home care, pet care, errands, concierge
911115 Laundry and dry cleaning | laundry, laundrette, laundromat, dry cleaning, dry cleaner, ironing service, wash and fold, linen service
911116 Housekeepers and home help | housekeeper, cleaning lady, home help, au pair, domestic help, cook, elderly care, home care, errands
911119 Babysitting and personal care | babysitting, babysitter, nanny, childcare, child care, daycare, elder care, carer, caregiver, companion
9212 Security guards and detectives | security, security guard, bouncer, bodyguard, private investigator, detective, alarm monitoring, patrol, door supervisor, cctv monitoring
921215 Security guards | security guard, guard, bouncer, door supervisor, night watchman, event security, bodyguard, patrol
921216 Private detectives | private investigator, detective, background check, investigation, surveillance
9412 Sport, hobby and social clubs | club, clubs, sports club, hobby club, social club, membership, football club, chess club, running club, book club
9510 Land and plots | land, plot, plots, building plot, farmland, field, acre, hectare, lot
9512 Buildings for sale or use | building, buildings, house, apartment, flat, office, shop, warehouse, barn
9513 Sheds and portable buildings | shed, sheds, garden shed, cabin, container home, portable office, gazebo, greenhouse, carport, tiny house, marquee
`;

const fold = (t) => String(t).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Words of a text, folded (case and accents), as search compares them. */
export const wordsOf = (t) => fold(t).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0);
// One form for singular and plural: "berries" = "berry", "boxes" = "box", "nails" = "nail", "cookies" = "cookie".
const stem = (w) => {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && w.endsWith('ie')) return `${w.slice(0, -2)}y`;
  if (w.length > 4 && /(?:s|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
};
const STOP = new Set(['and', 'the', 'for', 'of', 'all', 'kinds', 'other', 'its', 'with', 'out', 'in', 'to', 'by', 'or']);

/** Every code labelled here: { code, label, level, words }. Segments first, then families and classes in code order. */
export const CODES = [
  ...SEGMENTS.map((s) => ({ code: `unspsc:${s.segment}000000`, label: s.label, level: 'segment', words: s.words })),
  ...DATA.trim().split('\n').map((line) => {
    const [, d, label, words] = /^(\d{4}|\d{6}) (.+?) \| (.+)$/.exec(line);
    return { code: `unspsc:${d.padEnd(8, '0')}`, label, level: d.length === 4 ? 'family' : 'class', words: words.split(', ') };
  }),
];
const BY_CODE = new Map(CODES.map((x) => [x.code, x]));
// The index: a word's form → [{ i: CODES index, rest: the forms that must follow it, w: 3 a search word, 2 a label word }].
const INDEX = new Map();
for (const [i, x] of CODES.entries()) {
  const put = (forms, w) => { const k = forms[0]; if (!INDEX.has(k)) INDEX.set(k, []); INDEX.get(k).push({ i, rest: forms.slice(1), w }); };
  for (const p of x.words) { const f = wordsOf(p).map(stem); if (f.length > 0) put(f, 3); }
  for (const t of new Set(wordsOf(x.label))) if (!STOP.has(t) && (t.length >= 3 || /\d/.test(t))) put([stem(t)], 2);
}
const KEYS = [...INDEX.keys()].sort();

export const catOf = (code) => bytesToHex(sha256(utf8ToBytes(`${LISTING_V}${checkCode(code)}`)));
/** "unspsc:<8 digits>" from what an operator typed or pasted, or throws market_cat. */
export function checkCode(x) {
  const digits = typeof x === 'string' ? x.trim().replace(/^unspsc:/i, '').replace(/[\s.-]/g, '') : '';
  if (!/^\d{8}$/.test(digits)) fail('market_cat', `a category is an UNSPSC code of 8 digits (e.g. 50201706), not ${JSON.stringify(String(x).slice(0, 40))}`);
  if (!BY_SEGMENT.has(digits.slice(0, 2))) fail('market_cat', `${digits}: no UNSPSC segment ${digits.slice(0, 2)}`);
  if (/^\d\d00/.test(digits) && digits !== `${digits.slice(0, 2)}000000`) fail('market_cat', `${digits}: a family 00 under a code that is not a segment`);
  if (/^\d{4}00\d\d$/.test(digits) && !digits.endsWith('00')) fail('market_cat', `${digits}: a class 00 under a code that is not a family`);
  return `unspsc:${digits}`;
}
const digitsOf = (code) => checkCode(code).slice('unspsc:'.length);
export const segmentOf = (code) => `unspsc:${digitsOf(code).slice(0, 2)}000000`;
export const familyOf = (code) => `unspsc:${digitsOf(code).slice(0, 4)}0000`;
export const classOf = (code) => `unspsc:${digitsOf(code).slice(0, 6)}00`;
export function levelOf(code) {
  const d = digitsOf(code);
  return d.endsWith('000000') ? 'segment' : d.endsWith('0000') ? 'family' : d.endsWith('00') ? 'class' : 'commodity';
}
/** The code and each level above it, most specific first: a commodity's chain has 4 codes, a segment's 1. */
export const chainOf = (code) => [...new Set([checkCode(code), classOf(code), familyOf(code), segmentOf(code)])];
/** The rows an entry listed under code posts: itself, its class and its family; a segment only for a segment. ≤ 3. */
export const rowCodes = (code) => (levelOf(code) === 'segment' ? [checkCode(code)] : chainOf(code).slice(0, -1));
/** Our label for a code: its own, else its class's, family's or segment's. */
export const labelOf = (code) => chainOf(code).map((c) => BY_CODE.get(c)).find(Boolean).label;
/** The labelled families under a segment. */
export const familiesOf = (segment) => { const s = digitsOf(segment).slice(0, 2); return CODES.filter((x) => x.level === 'family' && x.code.startsWith(`unspsc:${s}`)).map((x) => x.code); };
/** The labelled codes one level below a segment (its families) or a family (its classes); none below a class. */
export function narrower(code) {
  const c = checkCode(code), lv = levelOf(c), d = digitsOf(c), want = lv === 'segment' ? 'family' : lv === 'family' ? 'class' : null;
  const pre = lv === 'segment' ? d.slice(0, 2) : d.slice(0, 4);
  return want ? CODES.filter((x) => x.level === want && x.code.slice(7).startsWith(pre)).map((x) => ({ code: x.code, label: x.label, level: x.level })) : [];
}
/** The codes a search asks the relay for (no one posts a segment row for a narrower entry): a segment, then its families; ≤ max. */
export const lookupCodes = (codes, max = 24) => [...new Set(codes.flatMap((c) => (levelOf(c) === 'segment' ? [c, ...familiesOf(c)] : [c])))].slice(0, max);

const RANK = { commodity: 3, class: 2, family: 1, segment: 0 };
/**
 * Codes for a search text, offline, at most 8: every 8-digit code in it, then the codes its words name. A word scores 3
 * where it is one of a code's search words (a phrase counts each of its words), 2 where it is in its label; a word of 4
 * or more letters found nowhere scores 1 where it begins one; singular and plural are one. Ranked by score, then class
 * before family before segment; a code drops out where a narrower code under it scored as well on each of its words.
 * → [{ code, label, level }].
 */
export function search(q) {
  const out = [], seen = new Set(), add = (code) => { if (!seen.has(code) && out.length < 8) { seen.add(code); out.push({ code, label: labelOf(code), level: levelOf(code) }); } };
  for (const m of String(q ?? '').matchAll(/(?:unspsc:)?\b\d{8}\b/gi)) { try { add(checkCode(m[0])); } catch {} }
  const t = wordsOf(String(q ?? '').replace(/(?:unspsc:)?\b\d{8}\b/gi, ' ')).slice(0, 16).map(stem);
  const hit = new Map();
  const mark = (i, from, n, w) => { if (!hit.has(i)) hit.set(i, new Array(t.length).fill(0)); const a = hit.get(i); for (let k = from; k < from + n; k++) a[k] = Math.max(a[k], w); };
  for (const [p, f] of t.entries()) {
    for (const x of INDEX.get(f) ?? []) if (x.rest.every((r, j) => t[p + 1 + j] === r)) mark(x.i, p, 1 + x.rest.length, x.w);
    if (f.length < 4 || INDEX.has(f)) continue;
    let lo = 0, hi = KEYS.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (KEYS[mid] < f) lo = mid + 1; else hi = mid; }
    for (let k = lo; k < KEYS.length && KEYS[k].startsWith(f); k++) if (KEYS[k] !== f) for (const x of INDEX.get(KEYS[k])) if (x.rest.length === 0) mark(x.i, p, 1, 1);
  }
  const found = [...hit].map(([i, a]) => ({ x: CODES[i], a, score: a.reduce((s, v) => s + v, 0) }));
  const covers = (d, y) => y.a.every((v, k) => d.a[k] >= v);
  const keep = found.filter((y) => !found.some((d) => d !== y && RANK[d.x.level] > RANK[y.x.level] && chainOf(d.x.code).includes(y.x.code) && covers(d, y)));
  keep.sort((a, b) => b.score - a.score || RANK[b.x.level] - RANK[a.x.level] || (a.x.code < b.x.code ? -1 : 1));
  for (const y of keep) add(y.x.code);
  return out;
}
