# -*- coding: utf-8 -*-
"""V11 • fitted strength trajectories and independent OpenSim quasi-static estimates."""

import argparse
import json
import math
import os
import sys
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

from anatomy_attachments import prepare_catalog
from build_twin import (
    mat_to_quat, REST_JOINTS, jaw_transform, mesh_joints, rigid_lengths,
    CATALOG_PATH,
    PROFILE_PATH, ASSETS_DIR, SIMTK_DIR,
    VIEWER_DATA_DIR,
    build_neutral_profile,
    rot_x,
    rot_y,
    rot_z,
    solve_skeleton,
)



# ============================================================
# OpenSim 4.5.2 真实双核肌骨模型封装
# ============================================================
PLATE_RADIUS=.225
# Body-fixed grasp stations. The hand frames of the two models differ.
PALM=(0.,-.062,0.)

def hinge_fraction(r):
    return .5+.5*math.cos(r["time"]*(2*math.pi/3))

def shoulder_angles(row,side):
    # Rajagopal Z-X-Y to MoBL plane/elevation/axial rotation.
    # Work in the right-arm frame, reflecting the left arm.
    f,a,r = (row.get(k+"_"+side,v) for k,v in (("arm_flex",0),("arm_add",-4),("arm_rot",0)))
    R=rot_z(f)@rot_x(a)@rot_y(r)
    elevation=math.degrees(math.acos(float(np.clip(R[1,1],-1,1))))
    plane=math.degrees(math.atan2(-R[0,1],-R[2,1])) if elevation>1e-6 else 0.
    base=rot_y(plane)@rot_x(-elevation)@rot_y(-plane)
    twist=base.T@R
    return plane,elevation,math.degrees(math.atan2(twist[0,2],twist[0,0]))


class OpenSimBiomechEngine:
    def __init__(self):
        self.ready = False
        self.lower_model = None
        self.lower_state = None
        self.arm_model = None
        self.arm_state = None
        self.lower_neutral_lm = {}
        self.arm_neutral_lm = {}
        self._init_models()

    def _init_models(self):
        try:
            import opensim as osim
            osim.Logger.removeFileSink()
            osim.Logger.setLevelString("error")
        except Exception as e:
            print(f"[WARN] OpenSim 不可用: {e}")
            return

        if not SIMTK_DIR.is_dir():
            return
        orig_cwd = os.getcwd()
        try:
            os.chdir(str(SIMTK_DIR))
            if (SIMTK_DIR / "RajagopalLaiUhlrich2023.osim").exists():
                self.lower_model = osim.Model("RajagopalLaiUhlrich2023.osim")
                # The assembler enforces coordinate ranges even for unlocked states.
                # Extend the non-actuated walking arms in memory, never edit the .osim.
                for side in "lr":
                    for prefix in ("arm_flex_", "arm_rot_"):
                        coord=self.lower_model.updCoordinateSet().get(prefix+side)
                        coord.setRangeMin(-math.pi)
                        coord.setRangeMax(math.pi)
                for side in ("l","r"):
                    self.lower_model.updCoordinateSet().get("subtalar_angle_"+side).setDefaultLocked(False)
                self.lower_state = self.lower_model.initSystem()
                self.lower_model.realizePosition(self.lower_state)
                self.lower_neutral_lm = self._sample_muscles(self.lower_model, self.lower_state)
            if (SIMTK_DIR / "MoBL_ARMS_millard.osim").exists():
                self.arm_model = osim.Model("MoBL_ARMS_millard.osim")
                self.arm_state = self.arm_model.initSystem()
                self._set_coord_deg(self.arm_model,self.arm_state,"shoulder_elv",4)
                self._set_coord_deg(self.arm_model,self.arm_state,"elbow_flexion",8)
                self.arm_model.assemble(self.arm_state)
                self.arm_model.realizePosition(self.arm_state)
                self.arm_neutral_lm = self._sample_muscles(self.arm_model, self.arm_state)
            self.ready = (self.lower_model is not None)
            print(
                f"[OPENSIM 4.5 READY] Rajagopal2023={self.lower_model.getMuscles().getSize() if self.lower_model else 0} 肌 | "
                f"MoBL_ARMS={self.arm_model.getMuscles().getSize() if self.arm_model else 0} 肌",
                flush=True,
            )
        finally:
            os.chdir(orig_cwd)

    def _set_coord_deg(self, model, state, name: str, deg: float):
        cset = model.getCoordinateSet()
        if cset.contains(name):
            c = cset.get(name)
            rad = math.radians(deg)
            rad = max(c.getRangeMin(), min(c.getRangeMax(), rad))
            c.setValue(state, rad, False)

    def _sample_muscles(self, model, state):
        return {m.getName(): m.getLength(state) for m in model.getMuscles()}

    def lower_state_for(self,row,kind):
        import opensim as osim
        m=self.lower_model
        st=osim.State(self.lower_state)
        for c in m.getCoordinateSet():
            k=c.getName()
            if k not in row or c.getLocked(st) or k.endswith("_beta"):
                continue
            v=float(row[k])
            if k in ("pelvis_tx","pelvis_ty","pelvis_tz"):
                c.setValue(st,v,False)
            elif k.startswith(("arm_flex_","arm_rot_")) and kind:
                # The walking model's default 90° coordinate bound cuts off
                # overhead elevation. Only unlock this state of the rigid arm.
                c.setClamped(st,False)
                c.setValue(st,math.radians(v),False)
            else:
                self._set_coord_deg(m,st,k,v)
        m.assemble(st)
        m.realizePosition(st)
        return st

    _reach=.030

    def _center_bar(self,row):
        # The loaded shaft is centred across the stance. Fit the two
        # near-straight arms to this line, rather than translating the whole
        # weight sideways when a tilted thorax displaces the shoulders.
        m=self.lower_model
        st=self.lower_state_for(row,"deadlift")
        mat=m.getBodySet().get("torso").getTransformInGround(st).R()
        axis=np.array([mat.get(2,j) for j in range(3)])
        for _ in range(3):
            st=self.lower_state_for(row,"deadlift")
            hands=self._grip_points(st,row,"deadlift")
            for (b,p),side,sign in zip(hands,"lr",(-1.,1.)):
                dz=.242*sign-b.findStationLocationInGround(st,p).get(2)
                R=rot_z(row["arm_flex_"+side])@rot_x(row["arm_add_"+side])@rot_y(row["arm_rot_"+side])
                a=-R[:,1]
                b=-(R@rot_z(row["elbow_flex_"+side]))[:,1]
                v=.291*a+.344*b
                pole=a-unit(v)*(unit(v)@a)
                goal=unit(v+dz*axis*[1.,1.,sign])*.6348
                q=arm_angles(*elbow_ik(goal,pole,.291,.344))
                for k,x in zip(("arm_flex","arm_add","arm_rot","elbow_flex"),q):row[k+"_"+side]=float(x)

    def _floor_grasp(self,row):
        # Solve the anterior excursion of the shoulder girdle for the
        # lift-off frame. The ground reaction on the plate is already zero.
        self._reach=0.
        st=self.lower_state_for(row,"deadlift")
        v=self.lower_model.getBodySet().get("torso").getTransformInGround(st).R().get(1,0)
        h=np.mean([b.findStationLocationInGround(st,p).get(1)
                   for b,p in self._grip_points(st,row,"deadlift")])
        self._reach=float((PLATE_RADIUS-h)/v)
        if abs(self._reach)>.055:
            raise ArithmeticError("Grip out of reach at lift-off")

    def _upper_state(self,row,side):
        import opensim as osim
        m=self.arm_model
        st=osim.State(self.arm_state)
        cs=["elv_angle","shoulder_elv","shoulder_rot","elbow_flexion","pro_sup","flexion","deviation"]
        angles=[*shoulder_angles(row,side),row.get("elbow_flex_"+side,8),
                row.get("pro_sup_"+side,90.)-90.,row.get("wrist_flex_"+side,0),row.get("wrist_dev_"+side,0)]
        for k,v in zip(cs,angles):
            self._set_coord_deg(m,st,k,v)
        m.assemble(st)
        m.realizePosition(st)
        # Rajagopal and MoBL do not share a pronation zero. In MoBL fit
        # the hand radial axis to the projected transverse overhand grip.
        # Rotation about the radioulnar joint gives a sinusoidal projection.
        if "time" in row:
            hand=m.getBodySet().get("hand")
            def proj(a):
                self._set_coord_deg(m,st,"pro_sup",a)
                m.realizePosition(st)
                return -hand.getTransformInGround(st).R().get(2,0)
            x,y,z=proj(-90),proj(0),proj(90)
            angles[4]=float(np.clip(math.degrees(math.atan2(z-x,2*y-x-z)),-90.,90.))
            self._set_coord_deg(m,st,"pro_sup",angles[4])
            m.assemble(st)
            m.realizePosition(st)
        return st,cs,angles

    def _grip_points(self,st,row,kind):
        """Use one line of action for whole-body balance and both arm solves.

        Align neutral GH centres. Transfer the MoBL shoulder excursion and
        palm vector to the thorax, reflect on the left, then close the grip
        on a common transverse shaft. Freeze material stations for virtual work.
        """
        import opensim as osim
        m=self.lower_model
        bodies=m.getBodySet()
        torso=bodies.get("torso").getTransformInGround(st).R()
        R=np.array([[torso.get(i,j) for j in range(3)] for i in range(3)])
        def hand(name,side):return bodies.get(name+"_"+side)
        if kind in (None,"squat"):
            return [(hand("hand",s),osim.Vec3(0.,-.075,0.)) for s in "lr"]
        b=self.arm_model.getBodySet()
        origin=b.get("humerus").getPositionInGround(self.arm_state).to_numpy()
        xyz=[]
        ctx=[]
        for side,mirror in (("l",np.array([1.,1.,-1.])),("r",np.ones(3))):
            sm,_,_=self._upper_state(row,side)
            palm=b.get("hand").findStationLocationInGround(sm,osim.Vec3(0.,-.079,0.) if kind=="deadlift" else osim.Vec3(*PALM)).to_numpy()
            shoulder=hand("humerus",side).getPositionInGround(st).to_numpy()
            if kind=="deadlift":
                shoulder=shoulder+R[:,0]*self._reach*hinge_fraction(row)
            xyz.append(shoulder+R@((palm-origin)*mirror))
            ctx.append((side,mirror,sm,shoulder))
        mid=np.mean(xyz,axis=0)
        self._grip_local={}
        self._grip_closure=[]
        self._raj_offset=[]
        result=[]
        for pt,(side,mirror,sm,shoulder) in zip(xyz,ctx):
            fixed=np.array([*mid[:2],pt[2]])
            self._grip_closure.append(round(float(np.linalg.norm(pt-fixed)*1000),3))
            target=origin+(R.T@(fixed-shoulder))*mirror
            local=self.arm_model.getGround().findStationLocationInAnotherFrame(
                sm,osim.Vec3(*target),b.get("hand"))
            self._grip_local[side]=tuple(local.to_numpy())
            h=hand("hand",side)
            raw=h.findStationLocationInGround(st,osim.Vec3(0.,-.075,0.)).to_numpy()
            self._raj_offset.append(np.round((fixed-raw)*1000,3).tolist())
            result.append((h,m.getGround().findStationLocationInAnotherFrame(st,osim.Vec3(*fixed),h)))
        return result

    def balance_pose(self,row,kind):
        """Rotate about the planted ankles or suspension axis until the
        gravity line lies within the support region. No muscle outputs enter
        the pose fit. The bench reactions are resolved separately.
        """
        if kind=="bench":
            return
        for _ in range(5):
            st=self.lower_state_for(row,kind)
            self.reactions(st,kind,SPECS[kind][1],row)
            stations=self.diagnostics["stations"]
            com=self.lower_model.calcMassCenterPosition(st).to_numpy()
            if kind=="pullup":
                dx=self.diagnostics["support_moment_nm"][0]/(BODY_KG*GRAVITY)
                dy=np.mean([x["xyz_m"][1] for x in stations])-com[1]
                if abs(dx)<.00003:
                    break
                row["pelvis_tilt"]-=math.degrees(math.atan2(dx,dy))
            else:
                external=[x for x in stations if x["vertical_n"]<0]
                xy=(BODY_KG*com[:2]-sum(np.array(x["xyz_m"][:2])*x["vertical_n"]/GRAVITY
                     for x in external))/(BODY_KG+SPECS[kind][1])
                center=np.mean([self.lower_model.getBodySet().get("calcn_"+s).getPositionInGround(st).get(0)
                                for s in "lr"])
                # Soft margin near heel and metatarsal heads.
                dx=xy[0]-center
                err=dx-np.clip(dx,.018,.166)
                if abs(err)<.00003:
                    break
                ankle_y=self.lower_model.getBodySet().get("talus_l").getPositionInGround(st).get(1)
                d=math.degrees(math.atan2(err,xy[1]-ankle_y))
                row["pelvis_tilt"]+=d
                for side in "lr":
                    row["ankle_angle_"+side]-=d

    def plant(self,row,kind):
        """Fit heel spacing, sole orientation and two-foot contact before
        computing ground reactions. Subtalar joints are prescribed by the
        floor, not driven by a fitted muscle or an artificial activation.
        """
        if kind not in STANCE:
            return
        from scipy.optimize import least_squares
        import opensim as osim
        m=self.lower_model
        st=self.lower_state_for(row,kind)
        names=("hip_flexion","hip_adduction","hip_rotation","knee_angle","ankle_angle","subtalar_angle")
        keys=[k+"_"+s for s in "lr" for k in names]
        cs=[m.getCoordinateSet().get(k) for k in keys]
        f=[m.getBodySet().get("calcn_"+s) for s in "lr"]
        x0=np.array([row[k] for k in keys])
        sd=np.tile([1.2,8.,8.,1.8,5.,6.],2)
        xmin=np.maximum(np.rad2deg([c.getRangeMin() for c in cs]),x0-3*sd)
        xmax=np.minimum(np.rad2deg([c.getRangeMax() for c in cs]),x0+3*sd)
        local=osim.Vec3(.045,-.012,0.)
        def fun(x):
            for c,v in zip(cs,np.radians(x)):
                c.setValue(st,v,False)
            m.realizePosition(st)
            e=[]
            feet=[]
            for b,sign in zip(f,(-1,1)):
                r=b.getTransformInGround(st).R()
                v=b.findStationLocationInGround(st,local).to_numpy()
                feet.append(v)
                yaw=math.atan2(r.get(2,0),r.get(0,0))
                e.extend([(v[2]-sign*STANCE[kind])/.0007,r.get(1,0)/.001,r.get(1,2)/.001,
                          (math.degrees(yaw)-sign*(12 if kind=="squat" else 8 if kind=="deadlift" else 4))/2.])
            e.extend((feet[0][:2]-feet[1][:2])/[.002,.0006])
            if kind=="bench":
                y=m.getBodySet().get("pelvis").findStationLocationInGround(st,osim.Vec3(-.147,0.,0.)).get(1)
                e.append(((feet[0][1]+feet[1][1])*.5-y+BENCH_Y)/.0006)
            return np.r_[e,(x-x0)/sd]
        res=least_squares(fun,np.clip(x0,xmin,xmax),bounds=(xmin,xmax),max_nfev=24)
        for key,x in zip(keys,res.x):row[key]=float(x)

    def root_translation(self,row,kind):
        """World placement from the assembled whole-body model, in metres."""
        import opensim as osim
        if kind=="deadlift" and row["time"]==0:
            self._reach=.030
        self.plant(row,kind)
        self.balance_pose(row,kind)
        s=self.lower_state_for(row,kind)
        bodies=self.lower_model.getBodySet()
        def pt(k,x,y,z):
            return bodies.get(k).findStationLocationInGround(s,osim.Vec3(x,y,z)).to_numpy()
        feet=np.array([pt("calcn_"+k,.045,-.012,0) for k in "lr"])
        if kind=="pullup":
            hand=np.mean([f.findStationLocationInGround(s,p).to_numpy() for f,p in self._grip_points(s,row,kind)],axis=0)
            dx,dy=-hand[0],HANG_Y-hand[1]
        elif kind=="bench":
            dx,dy=-pt("pelvis",0,0,0)[0],BENCH_Y-pt("pelvis",-.147,0,0)[1]
        else:
            dx,dy=-feet[:,0].mean(),-feet[:,1].min()
        row["pelvis_tx"]+=float(dx)
        row["pelvis_ty"]+=float(dy)
        if kind=="deadlift":
            self._center_bar(row)
            if row["time"]==0:
                self._floor_grasp(row)

    def reactions(self,st,kind,kg,row):
        """Signed kg at body-fixed stations. Positive values act downwards.
        The loads are frozen during the virtual displacement, including CoP.
        """
        import opensim as osim
        m=self.lower_model
        b=m.getBodySet()
        mass=BODY_KG if kind else m.getTotalMass(st)
        com=m.calcMassCenterPosition(st).to_numpy()
        def point(name,v):
            return b.get(name),osim.Vec3(*v)
        def world(p):
            return p[0].findStationLocationInGround(st,p[1]).to_numpy()
        def contact(p,y=0.,dz=0.):
            # Contact station at the pad/ground plane, defined once per frame.
            x,_,z=world(p)
            return (p[0],m.getGround().findStationLocationInAnotherFrame(
                 st,osim.Vec3(float(x),y,float(z+dz)),p[0]))
        hands=self._grip_points(st,row,kind)
        loads=[]
        arm_kg=[0.,0.]
        if kind=="pullup":
            z1,z2=[world(p)[2] for p in hands]
            if abs(z1-z2)<.05:
                raise ValueError("Collapsed pull-up grip")
            fraction=float(np.clip((com[2]-z2)/(z1-z2),0,1))
            arm_kg=[-mass*fraction,-mass*(1-fraction)]
            loads=[(*p,w) for p,w in zip(hands,arm_kg)]
        else:
            if kind=="squat":
                loads=[(*point("torso",(-.062,.413,0.)),kg)]
            elif kg:
                arm_kg=[kg/2.,kg/2.]
                loads=[(*p,w) for p,w in zip(hands,arm_kg)]
            total=mass+kg
            combined=(mass*com+sum(world((f,p))*w for f,p,w in loads))/total
            feet=[point("calcn_"+k,(.07,-.012,0.)) for k in "lr"]
            if kind=="bench":
                # The bench takes the upper-body load. Only the distal leg weight
                # is supported at each foot, from its sagittal moment about the hip.
                for side,foot in zip("lr",feet):
                    hip=world(point("femur_"+side,(0.,0.,0.)))[0]
                    moment=0.
                    for name in ("femur","patella","tibia","talus","calcn","toes"):
                        segment=b.get(name+"_"+side)
                        moment+=segment.getMass()*mass/m.getTotalMass(st)*(
                            world((segment,segment.getMassCenter()))[0]-hip)
                    loads.append((*contact(foot),-max(0.,moment/(world(foot)[0]-hip))))
                pads=[point("pelvis",(-.147,0.,0.)),point("torso",(-.10,.365,0.))]
                remain=mass+sum(w for f,p,w in loads)
                mx=mass*com[0]+sum(w*world((f,p))[0] for f,p,w in loads)
                x1,x2=[world(p)[0] for p in pads]
                back=float(np.clip((mx-remain*x1)/(x2-x1),0,remain))
                # Move the centre of pressure laterally within the pad to
                # balance the off-axis component of an asymmetric posture.
                mz=mass*com[2]+sum(w*world((f,p))[2] for f,p,w in loads)
                dz=np.clip((mz-(remain-back)*world(pads[0])[2]-back*world(pads[1])[2])/remain,-.12,.12)
                loads.extend([(*contact(pads[0],BENCH_Y,dz),back-remain),
                              (*contact(pads[1],BENCH_Y,dz),-back)])
            else:
                # Project the combined body + bar CoP onto the two foot segments.
                supports=[]
                for f,p in feet:
                    local=m.getGround().findStationLocationInAnotherFrame(st,
                        osim.Vec3(float(combined[0]),0.,f.getPositionInGround(st).get(2)),f)
                    supports.append(contact((f,osim.Vec3(float(np.clip(local.get(0),0.,.19)),-.012,0.))))
                z1,z2=[world(p)[2] for p in supports]
                fraction=float(np.clip((combined[2]-z2)/(z1-z2),0,1))
                loads.extend([(*supports[0],-total*fraction),(*supports[1],-total*(1-fraction))])
        balance=mass*com+sum(w*world((f,p)) for f,p,w in loads)
        self.diagnostics=dict(boundary=boundary(kind),load_kg=kg if kind!="pullup" else mass,
            stations=[dict(body=f.getName(),xyz_m=world((f,p)).round(6).tolist(),vertical_n=round(-w*GRAVITY,4))
                      for f,p,w in loads],
            imbalance_n=round(float((mass+sum(w for f,p,w in loads))*GRAVITY),6),
            support_moment_nm=[round(float(balance[i]*GRAVITY),3) for i in (0,2)],
            arm_kg=arm_kg,clamps=[],residuals_nm=[])
        if kind=="deadlift":
            self.diagnostics["reach_mm"]=round(1000*self._reach*hinge_fraction(row),4)
        if kind in STANCE:
            self.diagnostics["soles"]=[]
            for f,_ in feet:
                R=f.getTransformInGround(st).R()
                v=f.findStationLocationInGround(st,osim.Vec3(.045,-.012,0.)).to_numpy()
                self.diagnostics["soles"].append([*v.round(6).tolist(),round(R.get(1,0),6),round(R.get(1,2),6)])
        if kind and kind!="squat":
            self.diagnostics.update(closure_mm=self._grip_closure,raj_to_grip_mm=self._raj_offset)
        return mass,loads,arm_kg

    def _system(self,model,st,coords,ref,mass,loads,vertical,contacts=()):
        """Virtual work with the same coupled coordinates for fibre paths and loads."""
        muscles=list(model.getMuscles())
        # Separate gravity, external work and contact lever arms for audit.
        # An opposing pair of transverse forces along heel and forefoot can
        # transmit a free yaw moment, with no resultant horizontal force.
        free_yaw,pressure=[],[]
        if contacts and model is self.lower_model:
            import opensim as osim
            for b,p,direction in contacts:
                x,_,z=b.findStationLocationInGround(st,p).to_numpy()
                # Opposed lateral CoP offsets, no net change to support torque.
                pressure.append((b,*[model.getGround().findStationLocationInAnotherFrame(
                    st,osim.Vec3(x,0.,z+dz),b) for dz in (.03,-.03)]))
                free_yaw.append((b,*[model.getGround().findStationLocationInAnotherFrame(
                    st,osim.Vec3(x+dx,0.,z),b) for dx in (.06,-.06)]))
        # Wrapping is history dependent near a cylinder tangency. Start
        # both perturbations at the assembled centre, never at the preceding
        # perturbed length. Keep the activation solve on the original state.
        import opensim as osim
        model.realizePosition(st)
        lengths=np.array([m.getLength(st) for m in muscles])
        def sample(st):
            model.assemble(st)
            model.realizePosition(st)
            v=mass*model.calcMassCenterPosition(st).to_numpy()
            y=[np.dot(vertical,body.findStationLocationInGround(st,p).to_numpy()) for body,p,w in loads]
            yaw=sum(s*(b.findStationLocationInGround(st,a).get(2)-
                    b.findStationLocationInGround(st,c).get(2))/.12 for s,(b,a,c) in zip((1.,-1.),free_yaw))
            roll=sum(s*(b.findStationLocationInGround(st,a).get(1)-
                    b.findStationLocationInGround(st,c).get(1))/.06 for s,(b,a,c) in zip((1.,-1.),pressure))
            potential=GRAVITY*np.dot(vertical,v)
            station=sum(np.dot(direction,body.findStationLocationInGround(st,p).to_numpy())
                        for body,p,direction in contacts)
            return np.array([potential,station,yaw,roll,*y]+[m.getLength(st) for m in muscles])
        cs=[model.getCoordinateSet().get(k) for k in coords]
        deriv=[]
        wrap=[]
        h=1.e-5
        for c in cs:
            q=c.getValue(st)
            def delta(direction):
                probe=osim.State(st)
                c.setValue(probe,q+direction*h,False)
                return sample(probe)
            plus,minus=delta(1.),delta(-1.)
            deriv.append((plus-minus)/(2*h))
            wrap.append(np.maximum(abs(plus[-len(lengths):]-lengths),abs(minus[-len(lengths):]-lengths))>h)
        deriv=np.array(deriv)
        arm_ext=deriv[:,4:4+len(loads)]
        torque=deriv[:,0]+arm_ext@np.array([GRAVITY*w for _,_,w in loads])
        contact,yaw,arms=deriv[:,1],deriv[:,2],-deriv[:,4+len(loads):]
        model.realizePosition(st)
        # A path wrapping transition can jump between +/-h. Re-evaluate the
        # affected moment arm directly with Simbody instead of clipping it.
        for i,j in np.argwhere((np.abs(arms)>1.)|np.asarray(wrap)):
            native=muscles[j].computeMomentArm(st,cs[i])
            if not math.isfinite(native) or abs(native)>1.:
                raise ArithmeticError("Invalid moment arm "+muscles[j].getName())
            self.diagnostics.setdefault("wrap_rechecks",[]).append(
                [cs[i].getName(),muscles[j].getName(),round(float(arms[i,j]),6),round(native,6)])
            arms[i,j]=native
        for m in muscles:
            m.setActivation(st,0)
        model.equilibrateMuscles(st)
        model.realizeDynamics(st)
        cap=np.array([m.getMaxIsometricForce()*m.getActiveForceLengthMultiplier(st)*
                      m.getCosPennationAngle(st) for m in muscles])
        passive=np.array([max(0,m.getPassiveFiberForceAlongTendon(st)) for m in muscles])
        return dict(model=model,state=st,muscles=muscles,ref=ref,A=arms*cap,
                    b=torque-arms@passive,contact=contact,cap=cap,passive=passive,yaw=yaw,roll=deriv[:,3],
                    cs=coords,gravity=deriv[:,0],stations=arm_ext,torque=torque,passive_t=arms@passive)

    def _solve_systems(self,systems,link=None,normal=0.):
        """Static recruitment with one optional bilateral contact constraint.

        Contact reactions have equal magnitude, opposite directions and a
        common line of action. They do no virtual work on allowed motions.
        The vertical load stays fixed. No grip force is measured.
        """
        from scipy.linalg import block_diag
        from scipy.optimize import lsq_linear
        A=block_diag(*(x["A"] for x in systems))
        b=np.concatenate([x["b"] for x in systems])
        n=A.shape[1]
        low,high=np.zeros(n),np.ones(n)
        if link:
            # Minimum-norm regularization in units of mean contact normal load.
            # This is not a friction test. Report the signed reaction in N.
            A=np.column_stack([A,normal*np.concatenate([x["contact"] for x in systems])])
            low,high=np.r_[low,-np.inf],np.r_[high,np.inf]
        yaw_bound=0.
        if link=="foot_shear_n":
            # Equal and opposite sole torsion. Conservative 120 mm lever
            # with each transverse force limited to 0.20 of the lighter
            # foot normal force. Report this assumed contact explicitly.
            yaw_bound=.12*.20*min(d["vertical_n"] for d in self.diagnostics["stations"] if d["body"].startswith("calcn_"))
            if yaw_bound>0:
                cop_bound=.03*min(d["vertical_n"] for d in self.diagnostics["stations"] if d["body"].startswith("calcn_"))
                A=np.column_stack([A,yaw_bound*systems[0]["yaw"],cop_bound*systems[0]["roll"]])
                low,high=np.r_[low,-1.,-1.],np.r_[high,1.,1.]
                self.diagnostics["torsion_bound_nm"]=round(yaw_bound,3)
        # A 1 N m moment residual costs one fully recruited actuator.
        fit=lsq_linear(np.vstack([A,np.eye(A.shape[1])]),np.r_[b,np.zeros(A.shape[1])],
                       bounds=(low,high),method="bvls")
        if not fit.success or not np.isfinite(fit.x).all():
            raise RuntimeError(fit.message)
        error=A@fit.x-b
        if link:
            self.diagnostics[link]=round(float(fit.x[n]*normal),3)
        if yaw_bound:
            for i,s in enumerate(d for d in self.diagnostics["stations"] if d["body"].startswith("calcn_")):
                s["cop_dz_mm"]=round(float(1000*(1-2*i)*fit.x[n+2]*cop_bound/s["vertical_n"]),4)
            self.diagnostics["sole_torsion_nm"]=round(float(fit.x[n+1]*yaw_bound),3)
        result=[]
        start=eq=0
        for system in systems:
            muscles,st,ref=system["muscles"],system["state"],system["ref"]
            passive,cap=system["passive"],system["cap"]
            steps=len(system["b"])
            residual=float(np.linalg.norm(error[eq:eq+steps]))
            self.diagnostics["residuals_nm"].append(round(residual,4))
            # Each row contains the signed residual, gravitational demand,
            # externally required torque, passive, active and contact terms,
            # followed by dy/dq in m/rad for each recorded vertical station.
            r=slice(eq,eq+steps)
            components=np.column_stack([error[r], system["gravity"],system["torque"]-system["gravity"],
                system["passive_t"],system["A"]@fit.x[start:start+len(muscles)],
                A[r,n:]@fit.x[n:],system["stations"]])
            self.diagnostics.setdefault("dof",[]).append(dict(zip(system["cs"],components.round(6).tolist())))
            out={}
            for i,m in enumerate(muscles):
                key=m.getName()
                length=m.getLength(st)
                activation=fit.x[start+i]
                out[key]=dict(delta_pct=round(100*(length/ref[key]-1),2),
                    l_tilde=round(m.getNormalizedFiberLength(st),4),
                    passive_pct=round(100*passive[i]/m.getMaxIsometricForce(),3),
                    passive_n=round(passive[i],2),activation=round(100*activation,3),
                    force_n=round(cap[i]*activation,2),length_mm=round(length*1000,2),
                    neutral_mm=round(ref[key]*1000,2),residual_nm=round(residual,3))
            result.append(out)
            start+=len(muscles)
            eq+=steps
        return result

    def eval_frame_opensim(self,row,kind=None):
        import opensim as osim
        if not self.ready or not self.arm_model:
            raise RuntimeError("Both OpenSim models required")
        kg=SPECS[kind][1] if kind else 0.
        m=self.lower_model
        st=self.lower_state_for(row,kind)
        mass,loads,arm_kg=self.reactions(st,kind,kg,row)
        if kind:
            for c in m.getCoordinateSet():
                k=c.getName()
                if k in row and k not in ("pelvis_tx","pelvis_ty","pelvis_tz"):
                    actual=math.degrees(c.getValue(st))
                    if abs(actual-row[k])>.001:
                        self.diagnostics["clamps"].append(["body",k,round(row[k],4),round(actual,4)])
        coords=[k+"_"+s for s in "lr" for k in
                ("hip_flexion","hip_adduction","hip_rotation","knee_angle","ankle_angle")]
        feet=[a for a in loads if a[0].getName().startswith("calcn_")]
        contacts=[]
        normal=0.
        if kind and len(feet)==2:
            l,r=[body.findStationLocationInGround(st,pt).to_numpy() for body,pt,w in feet]
            axis=unit(r-l)
            contacts=[(body,pt,axis*sign) for (body,pt,w),sign in zip(feet,(-1,1))]
            normal=-.5*GRAVITY*sum(w for body,pt,w in feet)
        lower=self._system(m,st,coords,self.lower_neutral_lm,mass,loads,[0,1,0],contacts)
        metrics=self._solve_systems([lower],"foot_shear_n" if contacts else None,normal)[0]
        torso=m.getBodySet().get("torso").getTransformInGround(st).R()
        up=[torso.get(1,i) for i in range(3)]
        self.diagnostics["torso_up"]=np.round(up,6).tolist()
        lateral=[torso.get(2,i) for i in range(3)]
        m=self.arm_model
        upper=[]
        for side,external in zip("lr",arm_kg):
            st,coords,angles=self._upper_state(row,side)
            self.diagnostics.setdefault("upper_q_deg",[]).append(np.round(angles,5).tolist())
            for k,v in zip(coords,angles):
                actual=math.degrees(m.getCoordinateSet().get(k).getValue(st))
                if abs(actual-v)>.001:
                    self.diagnostics["clamps"].append([side,k,round(v,3),round(actual,3)])
            # Rigid contacts use the same force and point in both models.
            # Rigid grasp transmits load at palm. Wrist coordinates are held
            # by the shaft. Grip forces and finger muscle demands are unknown.
            arm_load=[(m.getBodySet().get("hand"),osim.Vec3(*self._grip_local[side]) if kind and external else osim.Vec3(*PALM),external)]
            sign=1 if side=="r" else -1
            axis=[sign*lateral[0],sign*lateral[1],lateral[2]]
            hand=[(*arm_load[0][:2],axis)] if kind and external else []
            upper.append(self._system(m,st,coords[:5] if kind else coords,self.arm_neutral_lm,
                m.getTotalMass(st),arm_load,[*up[:2],up[2]*sign],hand))
        normal=.5*GRAVITY*abs(sum(arm_kg))
        arms=self._solve_systems(upper,"shaft_axial_n" if normal else None,normal)
        for side,arm in zip("lr",arms):
            metrics.update({k+"_"+side:v for k,v in arm.items()})
        return metrics

OPENSIM_TO_ZANAT_MAP = [
    (("rectus femoris",), "recfem"),
    (("vastus lateralis",), "vaslat"),
    (("vastus medialis",), "vasmed"),
    (("vastus intermedius",), "vasint"),
    (("gluteus maximus",), "glmax2"),
    (("gluteus medius",), "glmed2"),
    (("gluteus minimus",), "glmin2"),
    (("biceps femoris", "long head"), "bflh"),
    (("biceps femoris", "short head"), "bfsh"),
    (("semitendinosus",), "semiten"),
    (("semimembranosus",), "semimem"),
    (("adductor magnus",), "addmagMid"),
    (("adductor longus",), "addlong"),
    (("adductor brevis",), "addbrev"),
    (("psoas major",), "psoas"),
    (("iliacus",), "iliacus"),
    (("sartorius",), "sart"),
    (("gracilis",), "grac"),
    (("tensor fasciae latae",), "tfl"),
    (("piriformis",), "piri"),
    (("gastrocnemius", "medial"), "gasmed"),
    (("gastrocnemius", "lateral"), "gaslat"),
    (("soleus",), "soleus"),
    (("tibialis anterior",), "tibant"),
    (("tibialis posterior",), "tibpost"),
    (("pectoralis major", "clavicular"), "PECM1"),
    (("pectoralis major", "abdominal"), "PECM3"),
    (("pectoralis major",), "PECM2"),
    (("latissimus dorsi",), "LAT2"),
    (("deltoid", "clavicular"), "DELT1"),
    (("deltoid", "acromial"), "DELT2"),
    (("deltoid", "spinal"), "DELT3"),
    (("deltoid",), "DELT2"),
    (("supraspinatus",), "SUPSP"),
    (("infraspinatus",), "INFSP"),
    (("subscapularis",), "SUBSC"),
    (("teres minor",), "TMIN"),
    (("teres major",), "TMAJ"),
    (("coracobrachialis",), "CORB"),
    (("biceps brachii", "long"), "BIClong"),
    (("biceps brachii",), "BICshort"),
    (("triceps brachii", "long"), "TRIlong"),
    (("triceps brachii", "lateral"), "TRIlat"),
    (("triceps brachii",), "TRImed"),
    (("brachialis",), "BRA"),
    (("brachioradialis",), "BRD"),
    (("anconeus",), "ANC"),
    (("supinator",), "SUP"),
    (("extensor carpi radialis longus",), "ECRL"),
    (("extensor carpi radialis brevis",), "ECRB"),
    (("flexor carpi radialis",), "FCR"),
    (("palmaris longus",), "PL"),
    (("pronator quadratus",), "PQ"),
    (("pronator teres",), "PT"),
    (("flexor carpi ulnaris",), "FCU"),
    (("extensor carpi ulnaris",), "ECU"),
    (("extensor digiti minimi",), "EDM"),
    (("extensor indicis",), "EIP"),
    (("extensor pollicis longus",), "EPL"),
    (("extensor pollicis brevis",), "EPB"),
    (("flexor pollicis longus",), "FPL"),
    (("abductor pollicis longus",), "APL"),
    (("fibularis longus",), "perlong"),
    (("fibularis brevis",), "perbrev"),
    (("extensor digitorum longus",), "edl"),
    (("extensor hallucis longus",), "ehl"),
    (("flexor digitorum longus",), "fdl"),
    (("flexor hallucis longus",), "fhl"),
]


def match_opensim_key(name_en: str, side: str) -> str:
    if side not in ("left", "right"):
        return ""
    low = name_en.lower()
    if low.endswith("fascia") or any(k in low for k in ("bursa","fascia ","sheath","retinaculum","ligament","tendon of")):
        return ""
    sfx = "l" if side == "left" else "r"
    for kws, os_base in OPENSIM_TO_ZANAT_MAP:
        if all(k in low for k in kws):
            return f"{os_base}_{sfx}"
    return ""


def load_mot_file(path: Path) -> Tuple[List[str], List[Dict[str, float]]]:
    lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
    hi = next(i for i, l in enumerate(lines) if "endheader" in l.lower())
    cols = lines[hi + 1].split()
    rows = []
    for ln in lines[hi + 2:]:
        if not ln.strip():
            continue
        vals = [float(x) for x in ln.split()]
        if len(vals) >= len(cols):
            rows.append({cols[i]: vals[i] for i in range(len(cols))})
    return cols, rows


# Each .mot includes time and 36 named Rajagopal coordinates. The two
# patellar coordinates are dependent. Symmetric lumbar rotation is zero.
OPENCAP_DIR = ASSETS_DIR / "opencap"
FITNESS_DIR = ASSETS_DIR / "fitness_mot"
SIDES = (("left",1,"l"),("right",-1,"r"))
BODY_KG = 65.0  # Synthetic reference mass for the six standard exercises
SPECS = {
    "squat": ("杠铃深蹲",60,"高杠置于上背，屈髋屈膝下降后站起。"),
    "deadlift": ("杠铃硬拉",80,"从胫骨前起杠，伸髋伸膝至站直后回落。"),
    "bench": ("杠铃卧推",50,"上背和骨盆由凳面支撑，落至胸前再推起。"),
    "pullup": ("引体向上",BODY_KG,"固定横杠宽握，自重悬垂后上拉，控制回落。"),
    "row": ("俯身杠铃划船",45,"保持髋铰链，将杠拉向上腹后放回。"),
    "ohp": ("站姿杠铃推举",35,"从肩前推至头顶，肩胛随手臂上回旋。"),
}
GRAVITY=9.80665
HANG_Y=2.19
BENCH_Y=.45
STANCE={"bench":.186,"squat":.167,"deadlift":.122,"ohp":.123,"row":.129}
def boundary(kind):
    return {"bench":"supine_bench","pullup":"hanging_pullup"}.get(kind,"standing_barbell")


def unit(v):
    return v / max(1.e-12, np.linalg.norm(v))


def elbow_ik(target,pole,h,f):
    """Two rigid links with a pole vector selecting the anatomical elbow plane."""
    axis=unit(target)
    radius=np.clip(np.linalg.norm(target),abs(h-f)+.0001,h+f-.00015)
    offset=(radius**2+h*h-f*f)/(2*radius)
    elbow=axis*offset+unit(pole-axis*np.dot(pole,axis))*math.sqrt(max(h*h-offset**2,0.))
    return unit(elbow),unit(axis*radius-elbow)


def arm_angles(upper,fore):
    # Right-arm convention (forward, up, outward). The forearm flexes toward local X.
    y=-upper
    z=unit(np.cross(fore,y))
    x=np.cross(y,z)
    r=np.column_stack((x,y,z))
    flex=math.atan2(-r[0,1],r[1,1])
    add=math.asin(np.clip(r[2,1],-1,1))
    twist=math.atan2(-r[2,0],r[2,2])
    elbow=math.acos(np.clip(upper@fore,-1,1))
    return np.degrees([flex,add,twist,elbow])


def grip_curve(kind,u,pitch):
    # Position relative to GH, in torso axes (anterior, superior, lateral).
    # Pole directions control the flexion plane, not the force distribution.
    if kind=="squat":
        return [.050,.060,.276],[-.24,-1.,.46],103
    if kind=="deadlift":
        # The shin passes behind the bar as the knees extend. Keep the bar
        # in front of the thighs at lockout, with a nearly straight elbow.
        z=-.127+.239*u-.056*math.sin(math.pi*u)
        return rot_z(pitch)@np.array([z,-math.sqrt(.6348**2-z*z-.068**2),.068]),[-1,0,.07],115
    if kind=="bench":
        # Set hand above elbow at the bottom. Move towards the shoulder
        # during ascent, preserving the transverse handle separation.
        return rot_z(-9)@np.array([.598-.377*u,-.143*u,.207]),np.array([-.22-.78*u,-.88*(1-u)+.156*u,.56*(1-u)]),115
    if kind=="pullup":
        return [.083+.092*u+.064*math.sin(math.pi*u),.592-.572*u,.215],[-.12,-1.,.75-.38*u],118
    if kind=="row":
        start=rot_z(pitch)@np.array([0.,-.627,.097])
        return start*(1-u)+np.array([.176,-.382,.097])*u,[-1.,-.35,.16],115
    x=.055+.209*(1.-u)**2+.056*math.sin(math.pi*u*1.6)*(1-u)
    # Transition from elbows forward in the rack to the scapular plane
    # overhead. Ease past the face before bringing the shaft back. Avoid
    # the TRIlong wrapping discontinuity near the old horizontal-arm pose.
    h=.5+.5*math.tanh(7.5*(u-.432))
    x-=.009*math.exp(-((u-.57)/.143)**2)
    y=.126+.502*u-.034*math.sin(math.pi*u)*math.exp(-((u-.398)/.152)**2)
    return [x,y,.079],[.52-.63*h,-1.,.125+.59*h],110


def squat_rhythm():
    from scipy.signal import savgol_filter
    from scipy.interpolate import PchipInterpolator
    _,trial=load_mot_file(OPENCAP_DIR/"opencap_4d5c3e_squat.mot")
    # Isolate the second repetition of this local trial. Smooth and normalize
    # the bilateral mean before transferring the timing to a high-bar squat.
    t=np.array([r["time"] for r in trial])
    out=[]
    for k in ("hip_flexion","knee_angle"):
        a=savgol_filter([.5*(r[k+"_l"]+r[k+"_r"]) for r in trial],17,3)
        peak=np.argmax(np.where((t>3.7)&(t<5.3),a,-np.inf))
        x=np.r_[np.linspace(3.67,t[peak],13),np.linspace(t[peak],5.29,13)[1:]]
        vals=PchipInterpolator(t,a)(x)
        vals-=np.linspace(vals[0],vals[-1],len(vals))
        out.append(np.clip(vals/vals[12],0,1))
    return out


def fitted_rows(kind):
    rhythm=squat_rhythm() if kind=="squat" else None
    rows=[]
    for i in range(25):
        u=.5-.5*math.cos(2*math.pi*i/24)
        pitch,hip,knee,spread={
            "deadlift":(51*(1-u)+9*math.sin(math.pi*u),119.-116.*u+8*math.sin(math.pi*u),90-87*u-10*math.sin(math.pi*u),3.0),
            "bench":(-90,-12,90,10.),
            "pullup":(-5*u,-4+42*u,35,1.5),
            "row":(41.5,60,22,3.0),
            "ohp":(-3*(1-u),1,3,3.0),
        }.get(kind,(0,0,0,0))
        if rhythm is not None:
            h,k=rhythm[0][i],rhythm[1][i]
            pitch=4+26*h
            hip=3+99*(.8*h+.2*k)
            knee=3+107*(.8*k+.2*h)
            spread=6+4*k
        trunk=pitch-(9 if kind=="bench" else -14*(1-u) if kind=="deadlift" else 0)
        target,pole,pron=grip_curve(kind,u,trunk)
        a,b=elbow_ik(np.array(target),np.array(pole),.291,.344)
        angles=arm_angles(a,b)
        row=dict(time=i/8,pelvis_tilt=-pitch,pelvis_list=0.,pelvis_rotation=0.,
                 pelvis_tx=0.,pelvis_ty=.94,pelvis_tz=0.,lumbar_extension=pitch-trunk,lumbar_bending=0.)
        for _,_,side in SIDES:
            for key,v in dict(hip_flexion=hip,hip_adduction=-spread,hip_rotation=-5 if kind=="squat" else 0,
                     knee_angle=knee,ankle_angle=0 if kind=="pullup" else knee+pitch-hip,
                     subtalar_angle=0,mtp_angle=0,arm_flex=angles[0],arm_add=angles[1],
                     arm_rot=angles[2],elbow_flex=angles[3],pro_sup=pron,wrist_flex=0,wrist_dev=0).items():
                row[key+"_"+side]=float(v)
        rows.append(row)
    return rows


def align(a,b):
    from scipy.spatial.transform import Rotation
    a,b=unit(a),unit(b)
    axis=np.cross(a,b)
    angle=math.atan2(np.linalg.norm(axis),np.dot(a,b))
    return Rotation.from_rotvec(unit(axis)*angle).as_matrix()


def transform(d,x):
    return np.asarray(d["p1"])+d["dR"]@(x-np.asarray(d["p0"]))


def floor_pitch(catalog,profile,neutral,gender,row,standard):
    # Calibrate each rigid skeleton at lift-off. Rotate the pelvis and trunk
    # about the hips, leave leg lengths, knee angles and sole plane untouched.
    from scipy.optimize import brentq
    def miss(a):
        return render_pose(catalog,profile,neutral,gender,"deadlift",row,standard,0.,a)[1]["equipment"]["center"][1]-PLATE_RADIUS
    return brentq(miss,-18.,18.,xtol=1e-7)


def render_pose(catalog,profile,neutral,gender,kind,row,standard,u,floor_offset=0.):
    """Retarget a joint sequence to the exported GLBs, respecting rigid pivots.
    The mesh and two biomechanical models have different segment lengths.
    """
    female=gender=="female"
    scale=.936 if female else 1.
    rest=REST_JOINTS[gender]
    def point(k,side=1):
        return np.array(rest[k])*[side,1,1]
    def bone(name):
        return np.array(next(b["center_"+gender] for b in catalog["bones"].values() if b["raw_name"]==name))
    ds={}
    def put(k,p0,p1,R):
        ds[k]=dict(p0=p0.tolist(),p1=p1.tolist(),dR=R,dq=mat_to_quat(R))
    def child(k,parent,p,R):
        put(k,p,transform(ds[parent],p),R)
    pelvis=np.array([0.,rest["hip"][1],rest["hip"][2]])
    center=pelvis+np.array([-row["pelvis_tz"],0,0])
    pitch=-standard["pelvis_tilt"]
    base=solve_skeleton(neutral,gender)
    pose=solve_skeleton(profile,gender)
    # Additional root pitch required to balance the centre of mass.
    adjust=-row["pelvis_tilt"]-pitch-profile["pelvis"]["anterior_tilt_deg"]
    if kind=="deadlift":
        adjust+=max(0.,profile["pelvis"]["anterior_tilt_deg"]+standard["hip_flexion_l"]-119.6)
    root=rot_x(pitch+adjust+floor_offset*(1.-u))
    def posture(k):
        return pose[k]["R"]@base[k]["R"].T
    Rp=root@posture("pelvis")
    put("pelvis",pelvis,center,Rp)
    child("sacrum","pelvis",bone("Sacrum"),Rp)
    parent="sacrum"
    for prefix,num in (("L",5),("T",12),("C",7)):
        for i in range(num,0,-1):
            k=prefix+str(i)
            pivot=bone({"C1":"Atlas (C1)","C2":"Axis (C2)"}.get(k,"Vertebra "+k))
            # A low arch with the upper back returning to the pad.
            ext=standard["lumbar_extension"] if kind=="deadlift" else 0.
            if kind=="bench":
                ext=-10 if prefix=="L" else (10-i*1.65 if prefix=="T" else 11-(8-i)*11/7)
            neck=0.
            if prefix=="C":
                neck=min(16,max(0.,pitch)*.32)*(8-i)/7
                if kind=="pullup":
                    neck=(5*u-min(8,max(0,-pitch-11)))*(8-i)/7
                if kind=="ohp":
                    neck+=14*(1-u)*(8-i)/7
            R=root@rot_x(-ext-neck)@posture(k)
            child(k,parent,pivot,R)
            if prefix=="C":
                ds[k]["p1"]=(np.asarray(ds[k]["p1"])+root[:,2]*profile["face_and_jaw"]["head_forward_shift_mm"]/7000.).tolist()
            parent=k
    if kind=="bench":
        # The generic OpenSim contact stations do not coincide with the two
        # GLB surfaces. Seat the posterior thorax and occiput on the pad by
        # rigid corrections about the lumbosacral and cervicothoracic joints.
        def seat(chain,segment,points,clearance):
            pivot=np.array(ds[chain[0]]["p1"])
            for _ in range(4):
                pt=min((transform(ds[segment],np.array(p)) for p in points),key=lambda p:p[1])
                err=center[1]-(.108 if female else .102)+clearance-pt[1]
                if abs(err)<1.e-6:
                    return
                turn=rot_x(math.degrees(math.atan2(err,pivot[2]-pt[2])))
                for key in chain:
                    d=ds[key]
                    pos=pivot+turn@(np.array(d["p1"])-pivot)
                    put(key,np.array(d["p0"]),pos,turn@d["dR"])
        # Posterior landmarks measured on the neutral meshes (metres).
        back=[([s*.061,1.256,-.129] if female else [s*.076,1.341,-.147]) for s in [-1,1]]
        head_pt=[0.,1.565,-.108] if female else [0.,1.670,-.120]
        chain=[k for k in ds if k[0] in "LTC"]
        seat(chain,"T6",back,.007 if female else .003)
        seat([k for k in chain if k[0]=="C"],"C1",[head_pt],.009)
    child("sternum","T5",bone("Body of sternum"),ds["T5"]["dR"])
    head=ds["C1"]["dR"]@posture("C1").T@posture("skull")
    child("skull","C1",np.array(ds["C1"]["p0"]),head)
    put("mandible", *jaw_transform(ds["skull"], mesh_joints(catalog, gender), profile["face_and_jaw"]))
    shoulders={}
    feet=[]
    for name,sg,side in SIDES:
        suffix="_"+name
        def q(k):
            return row[k+"_"+side]
        hip,knee,ank=[point(k,sg) for k in ("hip","knee","ankle")]
        top=transform(ds["pelvis"],hip)
        length=np.linalg.norm(knee-hip)
        shin=np.linalg.norm(ank-knee)
        fem=Rp@rot_x(-q("hip_flexion"))@rot_z(-sg*q("hip_adduction"))@rot_y(-sg*q("hip_rotation"))
        tib=fem@rot_x(q("knee_angle"))
        if kind!="pullup":
            # Feet stand on a single plane. Solve to fixed ankle separation;
            # the sagittal offset comes from the fitted hip and knee flexion.
            ankle_x=STANCE[kind]*scale
            ang=pitch+adjust-standard["hip_flexion_l"]
            z=-length*math.sin(math.radians(ang))-shin*math.sin(math.radians(ang+standard["knee_angle_l"]))
            dx=sg*ankle_x-top[0]
            reach2=length**2+shin**2+2*length*shin*math.cos(math.radians(standard["knee_angle_l"]))
            dy=math.sqrt(max(.001,reach2-dx**2-z**2))
            if kind=="bench":
                dy=BENCH_Y+(.108 if female else .102)-ank[1]
                z=math.sqrt(max(.001,reach2-dy**2-dx**2))
            t=np.array([sg*ankle_x,center[1]-dy,center[2]+z])
            pole=np.array([sg*(.35 if kind in ("squat","bench") else .09),0.,1.])
            a,b=elbow_ik(t-top,pole,length,shin)
            fem=align(fem@(knee-hip),a)@fem
            tib=align(tib@(ank-knee),b)@tib
        child("femur"+suffix,"pelvis",hip,fem)
        child("tibia"+suffix,"femur"+suffix,knee,tib)
        footR=rot_y(sg*(12 if kind=="squat" else 8 if kind=="deadlift" else 4)) if kind!="pullup" else rot_x(18.)
        child("foot"+suffix,"tibia"+suffix,ank,footR)
        feet.append(np.array(ds["foot"+suffix]["p1"]))
        sh=profile["shoulders"][name]
        elevation=shoulder_angles(row,side)[1]
        shrug=max(0,elevation-60)*.00024
        retract={"deadlift":.030*(1-u)*scale,"squat":-.012,"row":.016-.037*u,"bench":-.013,"pullup":.008-.025*u}.get(kind,0.)
        if kind=="pullup":
            shrug+=.010-.021*u
        joint=point("shoulder",sg)
        origin=np.array([sg*.018,1.434,.037])*scale
        # Elevation is a measured pair of offsets, not an increment on top
        # of the thoracic roll. Rotate the rigid clavicle to those heights.
        approx=ds["T2"]["dR"]@rot_y(-sg*math.degrees(math.atan2(retract+sh["protraction_mm"]*.001,.17*scale)))
        v=root.T@approx@(joint-origin)
        v[0]*=sg
        angle=math.asin(np.clip((joint[1]-origin[1]+shrug+sh["elevation_mm"]*.001)/math.hypot(v[0],v[1]),-1.,1.))
        clav=root@rot_z(sg*(math.degrees(angle-math.atan2(v[1],v[0]))))@root.T@approx
        child("clavicle"+suffix,"T2",origin,clav)
        shoulders[side]=transform(ds["clavicle"+suffix],joint)
        scap=ds["T3"]["dR"]@rot_z(sg*max(0.,elevation-30)/3.)@rot_y(-sg*(sh["winging_deg"]+retract*100))
        put("scapula"+suffix,joint,shoulders[side],scap)

    shoulder_mid=.5*(shoulders["l"]+shoulders["r"])
    # Use a single level shaft; re-solve each elbow on the displaced shoulders.
    grip_mid=shoulder_mid.copy()
    org=[point(k) for k in ("shoulder","elbow","wrist","grip")]
    h,f,g=[np.linalg.norm(y-x) for x,y in zip(org,org[1:])]
    basis=np.array([[0,0,1],[0,1,0],[1,0,0]])
    def arm_vectors(r,s):
        R=rot_z(r["arm_flex_"+s])@rot_x(r["arm_add_"+s])@rot_y(r["arm_rot_"+s])
        return -R[:,1],-(R@rot_z(r["elbow_flex_"+s]))[:,1]
    au,af=arm_vectors(standard,"l")
    motion=root@rot_x(-standard["lumbar_extension"])
    delta=motion@basis@(h*au+(f+g)*af)
    half=point("shoulder")[0]+delta[0]
    grip_mid[1:]+=delta[1:]
    if kind=="pullup":
        half=point("shoulder")[0]+.215*scale
        grip_mid[0]=0.
    if kind=="squat":
        half=point("shoulder")[0]+.276*scale
        target=transform(ds["T2"],np.array([0.,1.477,-.122])*scale)
        grip_mid[1:]=target[1:]
    if kind=="bench":
        # Endpoints: elbow under the hand at the chest, full reach at lockout.
        lateral=.207*scale
        depth=.143*scale
        half=point("shoulder")[0]+lateral
        grip_mid[2]=shoulder_mid[2]+depth*u
        edge=half-.5*(shoulders["l"][0]-shoulders["r"][0])
        # Saddle the 13 mm radius shaft on the measured pectoral envelope.
        # The GLBs have different chest depth and upper limb proportions.
        low=.204*scale
        high=math.sqrt(max(0.,(h+f+g-.00025)**2-edge*edge))
        grip_mid[1]=shoulder_mid[1]+(1-u)*high+u*low
    if kind=="deadlift":
        half=.242*scale
        ankle=np.mean(feet,axis=0)
        kn=np.mean([ds["tibia_"+n]["p1"] for n in ("left","right")],axis=0)
        hip_mid=np.mean([ds["femur_"+n]["p1"] for n in ("left","right")],axis=0)
        grip_mid[1]=ankle[1]+PLATE_RADIUS-point("ankle")[1]
        # Iterate the shaft against the shins and thighs. The two straight
        # arms set the height, the bar cannot sink into the nearest leg.
        for _ in range(8):
            y=grip_mid[1]
            a,b=(ankle,kn) if y<=kn[1] else (kn,hip_mid)
            t=float(np.clip((y-a[1])/(b[1]-a[1]),0,1))
            margin=.060+.028*t if y<=kn[1] else .088+.045*t
            grip_mid[2]=max((1-t)*a[2]+t*b[2]+margin*scale,ankle[2]+(.123-.022*u)*scale)
            grip_mid[1]=max(shoulders[s][1]-math.sqrt(max(0.,(h+f+g-.00016)**2
                -(grip_mid[0]+sign*half-shoulders[s][0])**2-(grip_mid[2]-shoulders[s][2])**2))
                for _,sign,s in SIDES)
    # Project the level bar into both reach spheres. In a hang the body is
    # then translated by the opposite displacement, keeping the bar fixed.
    for _,sg,side in SIDES:
        v=grip_mid+np.array([sg*half,0.,0.])-shoulders[side]
        v[1]=0
        radius=math.sqrt(max(0.,(h+f+g-.0002)**2-v@v))
        grip_mid[1]=np.clip(grip_mid[1],shoulders[side][1]-radius,shoulders[side][1]+radius)
    # Axial traction in the hinge, hang and overhead lockout. With the
    # shoulder girdle free, close the long arm by rotating the clavicle on
    # its sphere, without stretching any link or changing the shaft height.
    reach_adjust=[]
    for name,sg,side in SIDES:
        suffix="_"+name
        target=grip_mid+np.array([sg*half,0.,0.])
        axis_len=np.linalg.norm(target-shoulders[side])
        if kind=="deadlift" or (kind in ("ohp","pullup","bench") and axis_len>h+f+g-.018):
            clav=ds["clavicle"+suffix]
            origin=np.asarray(clav["p1"])
            a=shoulders[side]-origin
            d=target-origin
            n=unit(d)
            t=np.clip((a@a+d@d-(h+f+g-.00017)**2)/(2*np.linalg.norm(d)),-np.linalg.norm(a),np.linalg.norm(a))
            b=t*n+unit(a-n*(a@n))*math.sqrt(max(0.,a@a-t*t))
            weight=1. if kind=="deadlift" else np.clip((axis_len-h-f-g+.018)/.014,0.,1.)
            b=unit((1-weight)*a+weight*b)*np.linalg.norm(a)
            turn=align(a,b)
            reach_adjust.append(round(float(np.linalg.norm(b-a)*1000),4))
            put("clavicle"+suffix,np.asarray(clav["p0"]),origin,turn@clav["dR"])
            shoulders[side]=origin+b
            scap=ds["scapula"+suffix]
            put("scapula"+suffix,np.asarray(scap["p0"]),origin+b,turn@scap["dR"])
    for name,sg,side in SIDES:
        suffix="_"+name
        joint,elbow,wrist,grip=[point(k,sg) for k in ("shoulder","elbow","wrist","grip")]
        start=shoulders[side]
        mirror=np.diag([sg,1,1])@basis
        a,b=arm_vectors(row,side)
        target=grip_mid+np.array([sg*half,0.,0.])
        po=unit(a-unit(h*a+(f+g)*b)*(unit(h*a+(f+g)*b)@a))
        pole=motion@mirror@po
        if kind=="bench":
            # At the bottom the elbow lies one forearm below the hand.
            pole=(1-u)*pole+u*np.array([0.,-1.,0.])
        if kind=="squat":
            pole=motion@np.array([.46*sg,-1.,-.24])
        top,low=elbow_ik(target-start,pole,h,f+g)
        # Remove rest valgus before applying flexion and forearm pronation.
        z=unit(low-top*(top@low))
        y=-top
        A=np.column_stack([np.cross(y,z),y,z])
        B=A@rot_x(-math.degrees(math.acos(np.clip(top@low,-1.,1.))))
        Y=np.array([0.,-1.,0.])
        hum=A@align(elbow-joint,Y)
        ulna=B@align(wrist-elbow,Y)
        twist=rot_y(-sg*row["pro_sup_"+side])
        fore=B@twist@align(wrist-elbow,Y)
        hand=B@twist@align(grip-wrist,Y)
        child("humerus"+suffix,"clavicle"+suffix,joint,hum)
        child("forearm"+suffix,"humerus"+suffix,elbow,fore)
        child("ulna"+suffix,"humerus"+suffix,elbow,ulna)
        child("hand"+suffix,"forearm"+suffix,wrist,hand)
    foot_mid=np.mean(feet,axis=0)
    shift=np.array([0.,point("ankle")[1]-foot_mid[1],-foot_mid[2]])
    if kind=="bench":
        shift[1]=BENCH_Y+(.108 if female else .102)-center[1]
        shift[2]=.34-center[2]
    if kind=="pullup":
        shift=np.array([0.,HANG_Y-grip_mid[1],-grip_mid[2]])
    for d in ds.values():
        d["p1"]=(np.asarray(d["p1"])+shift).tolist()
    bar=grip_mid+shift
    errors=[np.linalg.norm(transform(ds["hand_"+n],point("grip",sg))-bar-[sg*half,0.,0.]) for n,sg,_ in SIDES]
    diag=dict(hip_flex_avg_deg=.5*(row["hip_flexion_l"]+row["hip_flexion_r"]),
        knee_flex_avg_deg=.5*(row["knee_angle_l"]+row["knee_angle_r"]),
        knee_asym_deg=row["knee_angle_r"]-row["knee_angle_l"],
        pelvis_shift_mm=1000*(center[0]-foot_mid[0]),
        spine_drift_mm=1000*(ds["C7"]["p1"][0]-ds["sacrum"]["p1"][0]),
        shoulder_diff_mm=1000*float(root[:,1]@(shoulders["r"]-shoulders["l"])),
        foot_height_mm=1000*(min(p[1] for p in feet)+shift[1]-point("ankle")[1]),
        grip_error_mm=1000*max(errors))
    diag={k:round(float(v),4) for k,v in diag.items()}
    diag["girdle_closure_mm"]=max(reach_adjust,default=0.)
    if kind=="deadlift":
        diag["rig_pitch_adjust_deg"]=round(floor_offset*(1.-u),5)
    diag["equipment"]=dict(type=kind,center=bar.tolist(),half_grip=float(half),bench_y=BENCH_Y)
    return ds,diag


def eval_exercise_frame_muscles(
    catalog: dict,
    deltas: Dict[str, dict],
    osim_metrics: Dict[str, dict],
    gender="male",
) -> Dict[str, list]:
    out = {}
    for mid, m in catalog["muscles"].items():
        if m["layer"] == "fascia":
            # Placement is driven by bone_deltas. No strain, tension or actuator.
            out[mid] = [0.0, 0.0, 0.0, 0]
            continue
        os_key = match_opensim_key(m["name_en"], m["side"])
        if os_key and os_key in osim_metrics:
            om = osim_metrics[os_key]
            dpct = float(om["delta_pct"])
            lt = float(om["l_tilde"])
            tension = min(98.0, max(8.0, 48.0 + abs(dpct) * 2.8 + float(om["passive_pct"]) * 0.45))
            out[mid] = [round(dpct, 2), round(tension, 1), round(lt, 3), 1, om["activation"], om["force_n"], om["passive_n"], om["residual_nm"], os_key, om["length_mm"], om["neutral_mm"]]
            continue

        l0, l1 = rigid_lengths(m, deltas, gender)
        dpct = (l1 / l0 - 1.) * 100.
        tension = min(96.0, max(10.0, 50.0 - dpct * 3.2))
        out[mid] = [round(dpct, 2), round(tension, 1), 0.0, 0]
    return out


# All 90 paired actuators enter the ranking. Pool subdivisions only within
# one anatomical muscle. Keep forces additive and activations as arithmetic means.
GROUPS={
    "臀大肌":"glmax1 glmax2 glmax3","臀中肌":"glmed1 glmed2 glmed3","臀小肌":"glmin1 glmin2 glmin3",
    "大收肌":"addmagDist addmagIsch addmagMid addmagProx","胸大肌":"PECM1 PECM2 PECM3",
    "三角肌":"DELT1 DELT2 DELT3","背阔肌":"LAT1 LAT2 LAT3","肱二头肌":"BIClong BICshort",
    "肱三头肌":"TRIlong TRIlat TRImed","股二头肌":"bflh bfsh","腓肠肌":"gasmed gaslat",
    "指浅屈肌":"FDSL FDSR FDSM FDSI","指深屈肌":"FDPL FDPR FDPM FDPI","指伸肌":"EDCL EDCR EDCM EDCI",
    "股外侧肌":"vaslat","股内侧肌":"vasmed","股中间肌":"vasint","股直肌":"recfem",
    "半膜肌":"semimem","半腱肌":"semiten","胫骨前肌":"tibant","胫骨后肌":"tibpost","比目鱼肌":"soleus",
    "肱肌":"BRA","肱桡肌":"BRD","肩胛下肌":"SUBSC","大圆肌":"TMAJ","小圆肌":"TMIN",
    "冈上肌":"SUPSP","冈下肌":"INFSP","旋前圆肌":"PT","腰大肌":"psoas","髂肌":"iliacus",
    "长收肌":"addlong","短收肌":"addbrev","梨状肌":"piri","阔筋膜张肌":"tfl","喙肱肌":"CORB",
    "股薄肌":"grac","缝匠肌":"sart","旋后肌":"SUP","旋前方肌":"PQ","肘肌":"ANC",
    "腓骨长肌":"perlong","腓骨短肌":"perbrev",
}
GROUP_NAME={k:name for name,keys in GROUPS.items() for k in keys.split()}


def group_rows(raw):
    groups={}
    for key in sorted(raw):
        if not key.endswith("_l"):
            continue
        k=key[:-2]
        groups.setdefault(GROUP_NAME.get(k,k),[]).append(k)
    focus={}
    for name,ids in groups.items():
        x=dict(name=name,osim_id="/".join(ids))
        for s in "lr":
            x[s+"_activation"]=round(sum(raw[k+"_"+s]["activation"] for k in ids)/len(ids),3)
            x[s+"_n"]=round(sum(raw[k+"_"+s]["force_n"] for k in ids),2)
        x["asym_pct"]=round(abs(x["l_activation"]-x["r_activation"]),3)
        focus[name]=x
    return focus


def rank_cycle(frames):
    measurements={}
    for group in frames[0]:
        a=np.array([[r[group][k] for k in ("l_activation","r_activation","l_n","r_n")] for r in frames])
        # Uniform samples including both ends. Trapezoidal time average.
        l,r,lf,rf=(.5*(a[1:]+a[:-1])).mean(axis=0)
        measurements[group]=dict(activation=round((l+r)/2,3),force_n=round((lf+rf)/2,2),
            asym_pp=round(abs(r-l),3),left_n=round(lf,2),right_n=round(rf,2))
    return dict(sorted(measurements.items(),key=lambda item:-item[1]["force_n"]))


def write_motion(engine,kind):
    rows=fitted_rows(kind)
    if kind=="row":
        # Hold a constant hinge throughout. Use the most restrictive frame
        # for balance and repeat the arm fit at the revised trunk angle.
        first=dict(rows[0])
        engine.balance_pose(first,kind)
        pitch=-first["pelvis_tilt"]
        for i,r in enumerate(rows):
            r["pelvis_tilt"]=-pitch
            t,pole,_=grip_curve(kind,.5-.5*math.cos(i*math.pi/12),pitch)
            angles=arm_angles(*elbow_ik(np.array(t),np.array(pole),.291,.344))
            for s in "lr":
                r["ankle_angle_"+s]=pitch+r["knee_angle_"+s]-r["hip_flexion_"+s]
                for k,v in zip(("arm_flex","arm_add","arm_rot","elbow_flex"),angles):
                    r[k+"_"+s]=float(v)
    for row in rows:
        engine.root_translation(row,kind)
    keys=[c.getName() for c in engine.lower_model.getCoordinateSet()
          if not c.getName().endswith("_beta") and c.getName()!="lumbar_rotation"]
    assert len(keys)==36 and all(set(row)=={"time",*keys} for row in rows)
    keys=["time"]+keys
    lines=["fitness_"+kind,"version=1","nRows=25","nColumns=37","inDegrees=yes","endheader","\t".join(keys)]
    lines.extend("\t".join(f"{r[k]:.9f}" for k in keys) for r in rows)
    path=FITNESS_DIR/("fitness_"+kind+".mot")
    path.write_text("\n".join(lines)+"\n",encoding="ascii")
    return read_motion(engine, kind)


def read_motion(engine, kind):
    """Use the exact frozen samples. Never refit or rewrite the V11 MOTs."""
    import opensim as osim
    path = FITNESS_DIR / ("fitness_" + kind + ".mot")
    keys = ["time"] + [c.getName() for c in engine.lower_model.getCoordinateSet()
                      if not c.getName().endswith("_beta") and c.getName() != "lumbar_rotation"]
    prev=Path.cwd()
    try:
        os.chdir(path.parent)
        tab=osim.TimeSeriesTable(path.name)
        assert tab.getNumRows()==25 and tab.getNumColumns()==36
        assert list(tab.getColumnLabels())==keys[1:]
    finally:
        os.chdir(prev)
    cols,loaded=load_mot_file(path)
    assert cols == keys and len(loaded) == 25
    vals=np.array([[r[k] for k in keys] for r in loaded])
    assert np.isfinite(vals).all() and np.allclose(vals[0,1:],vals[-1,1:]) and (np.diff(vals[:,0])>0).all()
    return loaded


def solve_standard(engine, kind, rows, n, catalog):
    out={"male_frames":[],"female_frames":[],"solutions":[]}
    sequence=[]
    floor_offsets={}
    # The 3 s sample is the 0 s pose at the next cycle boundary. Check the
    # source first; never close a non-periodic trajectory or edit its MOT.
    if len(rows) != 25 or rows[0]["time"] != 0. or rows[-1]["time"] != 3.:
        raise ValueError(f"Unexpected cycle duration or samples: {kind}")
    for key, value in rows[0].items():
        if key == "time":
            continue
        tol = 1e-8 if key in ("pelvis_tx", "pelvis_ty", "pelvis_tz") else 1e-5
        if not math.isclose(value, rows[-1][key], rel_tol=0., abs_tol=tol):
            raise ValueError(f"Non-periodic motion: {kind} {key}")
    out["source_end_row"] = dict(rows[-1])
    for idx,base in enumerate(rows):
        if idx == len(rows) - 1:
            # Reuse the calibrated coordinates, including the initial deadlift
            # grasp. Fitting again with the post-calibration reach moves the
            # bar. Keep the final timestamp and solve forces/diagnostics anew.
            base = dict(rows[0], time=base["time"])
            r = dict(out["solutions"][0]["row"], time=base["time"])
        else:
            r = dict(base)
            if idx==0 and kind=="deadlift":
                engine._floor_grasp(r)
        # Isolate the two boundary solves from intermediate OpenSim assembly
        # and muscle path history. Both start with identical fresh models.
        solver = engine
        if idx in (0, len(rows) - 1):
            solver = OpenSimBiomechEngine()
            if kind == "deadlift":
                solver._floor_grasp(r)
        raw=solver.eval_frame_opensim(r,kind)
        groups=group_rows(raw)
        sequence.append(groups)
        out["solutions"].append(dict(row=r,diagnostics=solver.diagnostics,
              muscles={k:[v["activation"],v["force_n"],v["passive_n"]] for k,v in raw.items()}))
        phase=idx/(len(rows)-1)
        for gender in ("male","female"):
            if kind=="deadlift" and idx==0:
                floor_offsets[gender]=floor_pitch(catalog,n,n,gender,r,base)
            ds,diag=render_pose(catalog,n,n,gender,kind,r,base,.5-.5*math.cos(phase*2*math.pi),
                floor_offsets.get(gender,0.))
            diag["residual_nm"]=max(solver.diagnostics["residuals_nm"])
            diag["support_nm"]=max(map(abs,solver.diagnostics["support_moment_nm"]))
            muscles=eval_exercise_frame_muscles(catalog,ds,raw,gender)
            deltas={k:{f:d[f] for f in ("p0","p1","dq")} for k,d in ds.items()}
            out[gender+"_frames"].append(dict(u=phase,diag=diag,bone_deltas=deltas,muscles=muscles))
    start, end = out["solutions"][0], out["solutions"][-1]
    if start["muscles"] != end["muscles"] or start["diagnostics"] != end["diagnostics"]:
        raise ArithmeticError(f"Non-periodic OpenSim solution: {kind}")
    for gender in ("male", "female"):
        frames = out[gender + "_frames"]
        if any(frames[0][k] != frames[-1][k] for k in ("bone_deltas", "muscles", "diag")):
            raise ArithmeticError(f"Non-periodic mesh: {kind} {gender}")
    out["cycle_ranking"]=rank_cycle(sequence)
    names=list(out["cycle_ranking"])[:5]
    for gender in ("male","female"):
        for frame,groups in zip(out[gender+"_frames"],sequence):
            frame["focus"]=[groups[k] for k in names]
    out["peak_diag"]=out["male_frames"][12]["diag"]
    out["peak_focus"]=out["male_frames"][12]["focus"]
    print(kind,list(out["cycle_ranking"].items())[:5],flush=True)
    return out


def build_fitness(*, output_dir=VIEWER_DATA_DIR, refit=False):
    import opensim as osim
    if osim.__version__!="4.5.2":
        raise RuntimeError("OpenSim 4.5.2 required")
    if refit:
        FITNESS_DIR.mkdir(exist_ok=True,parents=True)
    profile=json.loads(PROFILE_PATH.read_text("utf-8"))
    neutral=build_neutral_profile(profile)
    catalog=prepare_catalog(json.loads(CATALOG_PATH.read_text("utf-8")),solve_skeleton(neutral))
    engine=OpenSimBiomechEngine()
    exercises={}
    get_motion = write_motion if refit else read_motion
    if not engine.ready or not engine.arm_model:
        raise RuntimeError("Install both OpenSim models under simtk/ first")
    trials = {k: get_motion(engine, k) for k in SPECS}
    for kind,(name,weight,desc) in SPECS.items():
        key="fitness_"+kind
        modes = {"ideal": solve_standard(engine, kind, trials[kind], neutral, catalog)}
        exercises[key]=dict(id=key,name=name,category="健身无氧",boundary=boundary(kind),duration_s=3.,
            source_note="OpenCap 节律与关键帧拟合" if kind=="squat" else "生物力学关键帧拟合",
            biomech_desc=("自重 " if kind=="pullup" else "杠铃 ")+str(weight)+" kg · "+desc,modes=modes)
    payload=dict(schema_version="11.0-fitness",solver="OpenSim 4.5.2 · 关键帧拟合与准静态优化",
                 exercise_order=list(exercises),exercises=exercises)
    data=json.dumps(payload,ensure_ascii=False,allow_nan=False,separators=(",",":"))
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir/"exercises_data.json").write_text(data,"utf-8")
    print("OK",len(data),"characters",flush=True)


if __name__=="__main__":
    parser = argparse.ArgumentParser(description="重新求解六项标准健身动作")
    parser.add_argument("--output-dir", type=Path, default=VIEWER_DATA_DIR)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--data-only", action="store_true", help="读取已有的标准 MOT（默认）")
    modes.add_argument("--refit", action="store_true", help="重新拟合并覆盖六个标准 MOT")
    args = parser.parse_args()
    build_fitness(output_dir=args.output_dir, refit=args.refit)
